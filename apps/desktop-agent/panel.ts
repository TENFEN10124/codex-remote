import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname, release } from 'node:os'
import { join, relative } from 'node:path'
import { once } from 'node:events'
import { WebSocketServer, WebSocket } from 'ws'
import QRCode from 'qrcode'
import { z } from 'zod'
import { connect, discover, type Options, type Rpc } from '../../packages/codex-adapter/runtime.ts'
import { DirectAgentTransport, localNetworks } from '../../packages/protocol/direct.ts'
import { tunnelEndpoint, route } from '../../packages/protocol/index.ts'
import { fingerprint } from '../../packages/crypto/index.ts'
import {
  codexHome,
  projectPath,
  extraProjects,
  scanProjects,
  preferredProject,
  rememberProject,
} from './projects.ts'
import { Agent } from './agent.ts'
import { getSeed, privateDir, Store } from './store.ts'

const config = z
  .object({
    mode: route,
    port: z.number().int().min(1).max(65535),
    lan: z.string().max(15),
    tunnels: z.array(z.string().max(256)).max(32),
    extra: z.array(z.string().min(1).max(1024)).max(256).default([]),
    autoProjects: z.boolean().default(true),
    autoStart: z.boolean().default(true),
  })
  .strict()
type Config = z.infer<typeof config>
const flags = z
  .object({
    history: z.boolean(),
    write: z.boolean(),
    files: z.boolean(),
    attachments: z.boolean().default(false),
    queue: z.boolean().default(false),
  })
  .strict()
const fullAccess = () => ({ queue: true, history: true, write: true, files: true, attachments: true })
const profile = config.extend({ access: flags.optional() })
function persist(target: ReturnType<typeof project>, settings: Config, access: z.infer<typeof flags>) {
  writeFileSync(join(target.dir, 'panel.json'), JSON.stringify({ ...settings, access }), { mode: 0o600 })
  rememberProject(target.opts.cwd, target.opts.home)
}
const cmd = z.discriminatedUnion('op', [
  z.object({ op: z.literal('scan'), automatic: z.boolean().optional() }).strict(),
  z.object({ op: z.literal('load'), workspace: z.string().min(1).max(2048) }).strict(),
  z.object({ op: z.literal('save'), workspace: z.string().min(1).max(2048), config, flags }).strict(),
  z.object({ op: z.literal('start') }).strict(),
  z.object({ op: z.literal('stop') }).strict(),
  z.object({ op: z.literal('pair'), index: z.number().int().min(0).max(31) }).strict(),
  z
    .object({
      op: z.literal('allow'),
      code: z.string(),
      role: z.enum(['viewer', 'operator']),
    })
    .strict(),
  z.object({ op: z.literal('role'), code: z.string(), role: z.enum(['viewer', 'operator']) }).strict(),
  z.object({ op: z.literal('revoke'), code: z.string() }).strict(),
  z.object({ op: z.literal('cancel') }).strict(),
  z.object({ op: z.literal('exit') }).strict(),
])
const defaultConfig = (): Config => {
  const ips = localNetworks()
  return {
    mode: 'lan',
    port: 8787,
    lan: ips.length === 1 ? ips[0].address : '',
    tunnels: [],
    extra: [],
    autoProjects: true,
    autoStart: true,
  }
}
function project(path: string) {
  const cwd = projectPath(path, codexHome())
  const opts = discover(cwd)
  const dir = privateDir(opts.cwd, opts.home)
  return { opts, dir, store: new Store(join(dir, 'registry.sqlite')) }
}
function normalize(value: Config) {
  const v = { ...value, tunnels: [...new Set(value.tunnels.map(tunnelEndpoint))] }
  if (v.mode === 'lan' && !localNetworks().some((x) => x.address === v.lan))
    throw Error('请选择与手机同一网段的本机 IPv4 地址')
  if (v.mode === 'tunnel' && !v.tunnels.length) throw Error('请填写至少一个 HTTPS 或 WSS 隧道地址')
  return v
}
function loadConfig(dir?: string) {
  const file = dir && join(dir, 'panel.json')
  if (file && existsSync(file)) {
    try {
      const { access, ...settings } = profile.parse(JSON.parse(readFileSync(file, 'utf8')))
      // Pre-0.4.7 profiles never persisted permissions and defaulted to one project.
      if (!access) settings.autoProjects = true
      return { settings, access: access || fullAccess(), saved: true }
    } catch {
      // Never silently replace an unreadable route with a different listener.
      return {
        settings: { ...defaultConfig(), autoStart: false, lan: '' },
        access: fullAccess(),
        saved: false,
      }
    }
  }
  return { settings: defaultConfig(), access: fullAccess(), saved: false }
}
const ui = join(import.meta.dirname, 'ui')
const pluginRoot = existsSync(join(import.meta.dirname, '../.codex-plugin/plugin.json'))
  ? join(import.meta.dirname, '..')
  : join(import.meta.dirname, '../../plugins/codex-remote')
const version = JSON.parse(readFileSync(join(pluginRoot, '.codex-plugin/plugin.json'), 'utf8')).version
export async function openPanel(
  workspace?: string,
  openSettings = false,
  background = false,
  markPaused: (value: boolean) => void = () => {},
) {
  let error = ''
  let current: ReturnType<typeof project> | undefined
  let catalog = scanProjects()
  workspace ??= preferredProject(catalog.paths)
  if (workspace)
    try {
      current = project(workspace)
    } catch (e) {
      error = (e as Error).message
    }
  let { settings, access, saved } = loadConfig(current?.dir)
  let waiting = false
  let startError = ''
  let wake: NodeJS.Timeout | undefined
  let onClosed = () => {}
  let agent: Agent | undefined,
    busy = false,
    ending = false,
    retry: NodeJS.Timeout | undefined
  let pairIndex = 0
  let owner: WebSocket | undefined
  let idle: NodeJS.Timeout
  const key = randomBytes(32).toString('hex')
  const staticFiles = new Map([
    ['/', ['index.html', 'text/html']],
    ['/icon.png', ['icon.png', 'image/png']],
    ['/panel.css', ['panel.css', 'text/css']],
    ['/panel.js', ['panel.js', 'text/javascript']],
  ])
  const server = createServer((req, res) => {
    const file = staticFiles.get(req.url || '')
    if (req.headers.host !== authority || req.method !== 'GET' || !file) return void res.writeHead(404).end()
    res.writeHead(200, {
      'content-type': file[1] === 'image/png' ? file[1] : file[1] + '; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'content-security-policy':
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src ws://" +
        authority +
        "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    })
    res.end(readFileSync(join(file[1] === 'image/png' ? join(pluginRoot, 'assets') : ui, file[0])))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error('面板启动失败')
  const authority = '127.0.0.1:' + addr.port,
    origin = 'http://' + authority
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024, perMessageDeflate: false })
  let syncError = ''
  function shared(opts: Options, v: Config) {
    const extra = extraProjects(opts, v.extra, v.autoProjects ? catalog.paths : [])
    if (v.extra.some((path, i) => relative(extra[i].cwd, path) !== ''))
      throw Error('目录指向已改变，请检查并重新保存')
    return extra
  }
  function refreshProjects() {
    catalog = scanProjects()
    syncError = ''
    if (agent) {
      try {
        agent.updateProjects(shared(agent.opts, settings), catalog.names)
      } catch {
        agent.updateProjects([], catalog.names)
        syncError = '附加目录校验失败，已暂停共享附加目录，请检查设置'
      }
    }
  }
  function state() {
    const a = agent
    if (a?.invite && a.invite.expires <= Date.now()) a.cancelPair()
    const rpc = a?.sessions?.rpc
    return {
      version,
      syncError,
      sharedCount: a?.projects.size,
      host: hostname(),
      platform: process.platform + ' ' + release() + ' · ' + process.arch,
      workspace: current?.opts.cwd || '',
      codex: current?.opts.version || '',
      ips: localNetworks().map((i) => i.address),
      config: settings,
      flags: access,
      active: !!a,
      waiting,
      startError,
      background,
      connected: a?.online.size || 0,
      runtime: !a ? 'stopped' : !rpc || rpc.closed ? 'offline' : rpc.mode,
      endpoints: a ? (a.transport.opts.tunnels ?? [a.transport.endpoint]) : [],
      index: pairIndex,
      expires: a?.invite?.expires || 0,
      candidate: a?.candidate ? fingerprint(a.candidate) : '',
      devices:
        current?.store.records().map((d) => ({
          code: fingerprint(d.id),
          online: !!a?.online.has(d.id),
          role: d.role,
          stamp: d.stamp,
          mode: d.mode,
        })) || [],
      removed: current?.store.removed().map((d) => ({ code: fingerprint(d.id), stamp: d.stamp })) || [],
    }
  }
  function send(data: object) {
    if (owner?.readyState === WebSocket.OPEN && owner.bufferedAmount < 1e6) owner.send(JSON.stringify(data))
  }
  function retryConnection(a: Agent, opts: Options) {
    if (a !== agent || ending) return
    retry = setTimeout(
      () =>
        void connect(opts, 'auto', a.flags.queue)
          .then((rpc) => attach(a, opts, rpc))
          .catch(() => retryConnection(a, opts)),
      5000,
    )
  }
  function attach(a: Agent, opts: Options, rpc: Rpc) {
    if (a !== agent || ending) {
      rpc.close()
      return
    }
    a.attach(rpc)
    rpc.once('offline', () => retryConnection(a, opts))
  }
  async function stop() {
    clearTimeout(retry)
    clearTimeout(wake)
    waiting = false
    startError = ''
    const a = agent
    agent = undefined
    a?.cancelPair()
    a?.sessions?.rpc.close()
    await a?.transport.close()
    if (a && a.inflight.size)
      await new Promise<void>((r) => {
        const timer = setInterval(() => {
          if (!a.inflight.size) {
            clearInterval(timer)
            r()
          }
        }, 50)
      })
  }
  async function command(input: unknown) {
    const parsed = cmd.safeParse(input)
    if (!parsed.success) throw Error('请检查项目路径、端口和隧道地址格式')
    const p = parsed.data
    if (p.op === 'scan') {
      refreshProjects()
      return { catalog, automatic: p.automatic }
    }
    if (p.op === 'exit') {
      markPaused(true)
      setTimeout(() => void close(), 50)
      return
    }
    if (p.op === 'stop') {
      markPaused(true)
      await stop()
      syncError = ''
      return
    }
    if (p.op === 'load') {
      if (agent || waiting) throw Error('请先停止连接服务')
      const target = project(p.workspace)
      current?.store.close()
      current = target
      ;({ settings, access, saved } = loadConfig(target.dir))
      pairIndex = 0
      return
    }
    if (p.op === 'save') {
      if (agent || waiting) throw Error('请先停止连接服务')
      const v = normalize(p.config)
      const target = project(p.workspace)
      try {
        v.extra = extraProjects(target.opts, v.extra).map((p) => p.cwd)
        if (v.autoProjects) shared(target.opts, v)
      } catch (e) {
        target.store.close()
        throw e
      }
      try {
        persist(target, v, p.flags)
        saved = true
      } catch {
        target.store.close()
        throw Error('无法保存项目设置')
      }
      current?.store.close()
      current = target
      settings = v
      pairIndex = 0
      access = p.flags
      return
    }
    if (!current) throw Error('请先设置工作目录')
    const { store, opts, dir } = current
    if (p.op === 'role') {
      const item = store.devices().find((d) => fingerprint(d.id) === p.code)
      if (!item) throw Error('设备已移除')
      store.allow(item.id, p.role)
      if (agent?.online.has(item.id)) agent.transport.send(item.id, { type: 'device.role' })
      return
    }
    if (p.op === 'revoke') {
      const item = store.devices().find((d) => fingerprint(d.id) === p.code)
      if (!item) throw Error('设备已移除')
      if (agent) agent.revoke(p.code)
      else store.revoke(item.id)
      if (background && !store.devices().length) await stop()
      return
    }
    if (p.op === 'start') {
      if (agent) throw Error('服务已启动')
      if (waiting && (!store.devices().length || !existsSync(join(dir, 'device.key')))) {
        await stop()
        return
      }
      const v = normalize(settings)
      const link = new DirectAgentTransport({
        host: v.mode === 'lan' ? v.lan : '127.0.0.1',
        port: v.port,
        tunnels: v.mode === 'tunnel' ? v.tunnels : undefined,
        seed: getSeed(dir),
      })
      refreshProjects()
      const extra = shared(opts, v)
      const next = new Agent(opts, link, store, access, extra, catalog.names)
      next.onCandidate = () => send({ state: state() })
      try {
        await link.listen()
        if (waiting && !ending) {
          // Let an already paired phone sync while Codex is still coming online.
          waiting = false
          startError = ''
          agent = next
          void connect(opts, 'auto', access.queue)
            .then((rpc) => attach(next, opts, rpc))
            .catch(() => retryConnection(next, opts))
          return { catalog }
        }
        const rpc = await connect(opts, 'auto', access.queue)
        if (ending || (!background && !owner)) {
          rpc.close()
          throw Error('面板已断开')
        }
        try {
          persist(current, v, access)
          markPaused(false)
          saved = true
        } catch {
          rpc.close()
          throw Error('无法保存连接设置')
        }
        waiting = false
        startError = ''
        agent = next
        attach(next, opts, rpc)
        pairIndex = 0
        return { catalog }
      } catch (e) {
        await link.close()
        if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE')
          throw Error('端口已被占用，请在连接设置中更换端口')
        throw e
      }
      return
    }
    if (!agent) throw Error('请先启动连接服务')
    if (p.op === 'pair') {
      const endpoint = (agent.transport.opts.tunnels ?? [agent.transport.endpoint])[p.index]
      if (!endpoint) throw Error('请重新选择入口')
      pairIndex = p.index
      const invitation = agent.pair(endpoint)
      const qr = await QRCode.toDataURL(JSON.stringify(invitation), {
        errorCorrectionLevel: 'M',
        scale: 10,
        margin: 4,
      })
      return { qr }
    }
    if (p.op === 'cancel') {
      agent.cancelPair()
      return
    }
    if (p.op === 'allow' && !agent.authorize(p.code, p.role))
      throw Error('配对已过期或指纹不符，请刷新二维码')
  }
  // Only the desktop host can request unattended startup. Never issue a QR
  // invitation or synthesize a new identity during recovery.
  async function restore() {
    if (ending || !waiting || agent) return
    if (busy) {
      wake = setTimeout(restore, 1000)
      return
    }
    busy = true
    try {
      await command({ op: 'start' })
      send({ state: state(), catalog })
    } catch (e) {
      if (!ending && waiting) {
        startError = (e as Error).message || '启动失败'
        wake = setTimeout(restore, 5000)
      }
    } finally {
      busy = false
    }
  }
  function autoStart() {
    if (
      !background ||
      ending ||
      agent ||
      waiting ||
      !current ||
      !saved ||
      !settings.autoStart ||
      !current.store.devices().length ||
      !existsSync(join(current.dir, 'device.key'))
    )
      return false
    clearTimeout(idle)
    waiting = true
    void restore()
    return true
  }
  const projectRefresh = setInterval(() => {
    if (!busy && agent) {
      refreshProjects()
      send({ catalog, state: state() })
    }
  }, 15000)
  const refresh = setInterval(() => {
    if (owner && !busy) send({ state: state() })
  }, 1000)
  async function close() {
    if (ending) return
    ending = true
    clearTimeout(idle)
    clearTimeout(wake)
    clearInterval(refresh)
    clearInterval(projectRefresh)
    for (const client of sockets.clients) client.terminate()
    sockets.close()
    server.close()
    server.closeAllConnections()
    while (busy) await new Promise((r) => setTimeout(r, 50))
    await stop()
    current?.store.close()
    onClosed()
  }
  const expire = () => setTimeout(() => void close(), 60000)
  idle = expire()
  server.on('upgrade', (req, socket, head) => {
    if (
      ending ||
      req.headers.host !== authority ||
      req.headers.origin !== origin ||
      req.url !== '/panel' ||
      sockets.clients.size >= 8
    ) {
      socket.destroy()
      return
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      const timeout = setTimeout(() => ws.terminate(), 4000)
      ws.on('error', () => ws.terminate())
      ws.on('close', () => {
        clearTimeout(timeout)
        if (owner !== ws) return
        owner = undefined
        agent?.cancelPair()
        if (!ending && !(background && (agent || waiting || current?.store.devices().length))) idle = expire()
      })
      ws.once('message', (data) => {
        if (data.toString() !== key || owner) {
          ws.close(1008)
          return
        }
        clearTimeout(timeout)
        clearTimeout(idle)
        owner = ws
        send({ state: state(), catalog, error, openSettings })
        openSettings = false
        error = ''
        ws.on('message', async (buf) => {
          if (owner !== ws) return
          if (busy || ending) {
            send({ error: '操作进行中，请稍候' })
            return
          }
          busy = true
          try {
            const payload = JSON.parse(buf.toString())
            const result = await command(payload)
            if (owner === ws) send({ done: payload.op, state: state(), ...result })
          } catch (e) {
            if (owner === ws) send({ error: (e as Error).message || '操作失败', state: state() })
          } finally {
            busy = false
          }
        })
      })
    })
  })
  return {
    url: origin + '/#' + key,
    close,
    autoStart,
    onClose(callback: () => void) {
      onClosed = callback
    },
    prepareOpen(settings: boolean) {
      if (ending) return false
      openSettings = settings
      if (owner) {
        const previous = owner
        owner = undefined
        agent?.cancelPair()
        previous.close(1000)
      }
      if (!background || !(agent || waiting || current?.store.devices().length)) {
        clearTimeout(idle)
        idle = expire()
      }
      return true
    },
  }
}
