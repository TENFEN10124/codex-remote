import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { setTimeout as pause } from 'node:timers/promises'
import { WebSocket as WS } from 'ws'
import { PNG } from 'pngjs'
import jsQR from 'jsqr'
import { openPanel } from '../apps/desktop-agent/panel.ts'
import { invitation } from '../packages/protocol/index.ts'
import { DirectClientTransport } from '../packages/protocol/transport.ts'
import { RemoteClient } from '../packages/protocol/client.ts'
import { identity, fingerprint } from '../packages/crypto/index.ts'
import type { Json } from '../packages/codex-adapter/runtime.ts'

function scan(src: string) {
  const { width, height, data } = PNG.sync.read(Buffer.from(src.split(',')[1], 'base64'))
  const decode = jsQR as unknown as (
    pixels: Uint8ClampedArray,
    width: number,
    height: number,
  ) => { data: string } | null
  const result = decode(new Uint8ClampedArray(data), width, height)
  assert(result, '无法解码配对二维码')
  return invitation.parse(JSON.parse(result.data))
}
async function wait(check: () => unknown, timeout = 15000) {
  for (let i = 0; i < timeout / 50; i++) {
    if (check()) return
    await pause(50)
  }
  throw Error('等待面板或手机状态超时')
}

test(
  '本机配置面板、入口切换、扫码、只读授权与解绑',
  { skip: process.env.SKIP_CODEX === '1', timeout: 60000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'remote-panel-'))
    const workspace = join(root, 'test project')
    mkdirSync(workspace)
    const saved = { ...process.env }
    process.env.LOCALAPPDATA = root
    if (process.platform !== 'win32') process.env.HOME = root
    process.env.CODEX_HOME = join(root, 'codex')
    mkdirSync(process.env.CODEX_HOME)
    if (process.platform === 'win32')
      writeFileSync(join(process.env.CODEX_HOME, 'config.toml'), '[windows]\nsandbox = "unelevated"\n')
    let panel: Awaited<ReturnType<typeof openPanel>> | undefined
    let phone: DirectClientTransport | undefined
    t.after(async () => {
      phone?.disconnect()
      await panel?.close()
      process.env = saved
      rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    })
    panel = await openPanel(workspace)
    const url = new URL(panel.url)
    assert.equal(url.hostname, '127.0.0.1')
    const html = await fetch(url.origin)
    assert.equal(html.headers.get('cache-control'), 'no-store')
    const markup = await html.text()
    assert.match(markup, /扫码配对/)
    assert.ok(markup.includes('src="/icon.png"') && markup.includes('href="/icon.png"'))
    const icon = await fetch(url.origin + '/icon.png')
    assert.equal(icon.headers.get('content-type'), 'image/png')
    const source = readFileSync(join(import.meta.dirname, '../apps/mobile/assets/icon.png'))
    assert.deepEqual(Buffer.from(await icon.arrayBuffer()), source)
    const dir = join(import.meta.dirname, '../plugins/codex-remote')
    const manifest = JSON.parse(readFileSync(join(dir, '.codex-plugin/plugin.json'), 'utf8'))
    for (const field of ['logo', 'composerIcon'])
      assert.deepEqual(readFileSync(join(dir, manifest.interface[field])), source)
    assert.match(markup, /会话图片与交付文件/)
    assert.doesNotMatch(markup, /Git 变更|审核员|value="(?:reviewer|admin)"/)
    const wsUrl = 'ws://' + url.host + '/panel'
    const wrong = new WS(wsUrl, { origin: url.origin })
    await once(wrong, 'open')
    wrong.send('invalid')
    assert.equal((await once(wrong, 'close'))[0], 1008)
    const ws = new WS(wsUrl, { origin: url.origin })
    let state: Json = {}
    const results: Json[] = []
    ws.on('message', (bytes) => {
      const m = JSON.parse(bytes.toString())
      if (m.state) state = m.state
      if (m.done || m.error) results.push(m)
    })
    await once(ws, 'open')
    ws.send(url.hash.slice(1))
    await wait(() => state.version)
    assert(state.workspace)
    assert(!state.active && state.config.autoStart && state.config.autoProjects)
    assert.deepEqual(state.flags, { write: true, queue: true, history: true, files: true, attachments: true })
    async function command(op: string, args: Json = {}, error = false) {
      ws.send(JSON.stringify({ op, ...args }))
      await wait(() => results.length)
      const m = results.shift()!
      if (error) assert(m.error)
      else assert.equal(m.done, op, m.error)
      return m
    }
    const probe = createServer().listen(0, '127.0.0.1')
    await once(probe, 'listening')
    const addr = probe.address()
    t.after(() => {
      if (probe.listening) probe.close()
    })
    assert(addr && typeof addr !== 'string')
    const config = { port: addr.port, mode: 'tunnel', lan: '', tunnels: ['http://example.com'] }
    assert.equal(state.flags.attachments, true)
    const settings = { workspace, config, flags: { ...state.flags, attachments: true } }
    await command('save', settings, true)
    config.tunnels = ['https://home.example.com', 'wss://work.example.com:9443/codex']
    const extra = join(root, 'additional')
    mkdirSync(extra)
    await command('save', { ...settings, config: { ...config, extra: [workspace] } }, true)
    await command('save', { ...settings, config: { ...config, extra: [process.env.CODEX_HOME] } }, true)
    await command('save', { ...settings, config: { ...config, extra: [extra] } })
    await command('load', { workspace: extra })
    assert.equal(state.config.extra.length, 0)
    await command('load', { workspace })
    assert.equal(state.config.tunnels[1], config.tunnels[1])
    assert.deepEqual(state.config.extra, [extra])
    assert.equal(state.config.autoProjects, true)
    const found = join(root, '自动发现')
    mkdirSync(found)
    const listProjects = (paths: string[], names: string[] = []) => {
      const db = new DatabaseSync(join(process.env.CODEX_HOME!, 'state_99.sqlite'))
      try {
        db.exec(
          'CREATE TABLE IF NOT EXISTS projects(id TEXT,position INTEGER,name TEXT);CREATE TABLE IF NOT EXISTS project_roots(project_id TEXT,position INTEGER,path TEXT);DELETE FROM projects;DELETE FROM project_roots;',
        )
        paths.forEach((p, i) => {
          db.prepare('INSERT INTO projects VALUES(?,?,?)').run(String(i), i, names[i] ?? null)
          db.prepare('INSERT INTO project_roots VALUES(?,0,?)').run(String(i), p)
        })
      } finally {
        db.close()
      }
    }
    listProjects([extra, workspace, found], ['固定名称', '主项目', '产品设计'])
    assert.deepEqual((await command('scan')).catalog.paths, [extra, workspace, found])
    await command('save', {
      ...settings,
      flags: { ...state.flags, attachments: false },
      config: { ...config, extra: [extra], autoProjects: true },
    })
    await command('load', { workspace })
    assert.equal(state.config.autoProjects, true)
    assert.deepEqual(state.config.extra, [extra])
    assert.equal(state.flags.attachments, false)
    await command('save', { ...settings, config: state.config })
    // Keep the local test port reserved while writing and reloading the test settings.
    probe.close()
    await once(probe, 'close')
    assert.equal(state.flags.attachments, true)
    await command('start')
    const first = scan((await command('pair', { index: 0 })).qr)
    const next = scan((await command('pair', { index: 1 })).qr)
    assert.equal(first.endpoint, 'wss://home.example.com/ws')
    assert.equal(next.endpoint, config.tunnels[1])
    assert(first.token !== next.token && next.expires > Date.now())
    assert(!JSON.stringify(state).includes(next.token))
    const seed = randomBytes(32)
    const code = fingerprint(identity(seed))
    // Leave the selected WSS endpoint in the invitation. Forward only the socket to this local test server.
    phone = new DirectClientTransport({
      ...next,
      seed,
      target: next.agent,
      random: randomBytes,
      createSocket: (endpoint) => new WebSocket('ws://127.0.0.1:' + config.port + new URL(endpoint).pathname),
    })
    const client = new RemoteClient(phone, next.token)
    let role = '',
      revoked = false
    let primary = ''
    let spaces: Json[] = []
    client.onSync = (data) => {
      primary = data.workspace
      spaces = data.workspaces
      role = data.role
    }
    client.onRevoked = () => {
      revoked = true
    }
    phone.connect()
    await wait(() => state.candidate === code)
    await command('allow', { code: 'mismatch', role: 'viewer' }, true)
    assert.equal(state.devices.length, 0)
    await command('allow', { code, role: 'viewer' })
    await wait(() => role === 'viewer' && state.devices[0]?.online)
    assert.equal(state.devices[0].mode, 'tunnel')
    assert.equal(state.expires, 0)
    await assert.rejects(client.call({ type: 'codex.thread.start', payload: {} }), /权限/)
    await command('role', { code, role: 'operator' })
    await wait(() => role === 'operator')
    assert.equal(state.devices[0].role, 'operator')
    assert.deepEqual(
      spaces.map((s) => s.path),
      [workspace, extra, found],
    )
    assert.equal(primary, '主项目')
    assert.deepEqual(
      spaces.map((s) => s.name),
      ['主项目', '固定名称', '产品设计'],
    )
    const ids = spaces.map((s) => s.id)
    client.workspaceId = spaces[2].id
    const { thread } = await client.call({ type: 'codex.thread.start', payload: {} })
    assert(thread.id)
    listProjects([extra, workspace, found], ['同名', '主项目新名称', '同名'])
    await command('scan')
    await wait(() => primary === '主项目新名称')
    assert.deepEqual(
      spaces.map((s) => s.name),
      ['主项目新名称', '同名', '同名'],
    )
    assert.deepEqual(
      spaces.map((s) => s.id),
      ids,
    )
    assert.equal(client.workspaceId, ids[2])
    assert.equal(
      (await client.call({ type: 'codex.thread.resume', payload: { threadId: thread.id } })).thread.id,
      thread.id,
    )
    listProjects([workspace])
    await command('scan')
    await wait(() => spaces.length === 2)
    assert.deepEqual(
      spaces.map((s) => s.name),
      ['test project', 'additional'],
    )
    assert.deepEqual(
      spaces.map((s) => s.path),
      [workspace, extra],
    )
    await assert.rejects(client.call({ type: 'codex.thread.list', payload: {} }), /未授权/)
    listProjects([workspace, found])
    // Simulate adding a new project in Codex without touching the panel.
    await wait(() => spaces.length === 3, 24000)
    assert.equal(spaces[2].id, client.workspaceId)
    assert((await client.call({ type: 'codex.thread.list', payload: {} })).threads instanceof Array)
    client.workspaceId = undefined
    await command('role', { code, role: 'viewer' })
    await wait(() => role === 'viewer')
    await command('revoke', { code })
    await command('role', { code, role: 'operator' }, true)
    await wait(() => revoked)
    assert.equal(state.devices.length, 0)
    assert.equal(state.removed[0].code, code)
    await command('pair', { index: 0 })
    await command('cancel')
    assert.equal(state.expires, 0)
    await command('stop')
    assert.equal(state.active, false)
    ws.close()
  },
)
