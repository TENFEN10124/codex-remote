import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'
import { WebSocket as WS } from 'ws'
import { openPanel } from '../apps/desktop-agent/panel.ts'
import { privateDir, Store, getSeed } from '../apps/desktop-agent/store.ts'
import { preferredProject, rememberProject } from '../apps/desktop-agent/projects.ts'
import { identity, fingerprint } from '../packages/crypto/index.ts'
import { DirectClientTransport } from '../packages/protocol/transport.ts'
import { RemoteClient } from '../packages/protocol/client.ts'
import { discover, Rpc, type Json } from '../packages/codex-adapter/runtime.ts'

async function wait(check: () => unknown, timeout = 16000) {
  const end = Date.now() + timeout
  while (!check()) {
    if (Date.now() > end) throw Error('等待自动连接超时')
    await pause(60)
  }
}

async function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cr-launch-')))
  const env = { ...process.env }
  const home = join(root, 'home'),
    cwd = join(root, 'primary'),
    other = join(root, 'another')
  process.env.CODEX_HOME = home
  process.env.LOCALAPPDATA = root
  if (process.platform !== 'win32') process.env.HOME = root
  for (const dir of [home, cwd, other]) mkdirSync(dir)
  writeFileSync(
    join(home, '.codex-global-state.json'),
    JSON.stringify({ 'electron-saved-workspace-roots': [other, cwd] }),
  )
  const dir = privateDir(cwd, home),
    seed = randomBytes(32),
    id = identity(seed)
  const store = new Store(join(dir, 'registry.sqlite'))
  store.allow(id, 'operator')
  store.close()
  const target = identity(getSeed(dir))
  const portHolder = createServer((socket) => socket.destroy()).listen(0, '127.0.0.1')
  await once(portHolder, 'listening')
  const addr = portHolder.address()
  assert(addr && typeof addr !== 'string')
  const port = addr.port
  const config = {
    mode: 'tunnel',
    lan: '',
    port,
    tunnels: ['wss://demo.example.com/ws'],
    autoProjects: false,
  }
  const file = join(dir, 'panel.json')
  writeFileSync(file, JSON.stringify(config))
  const phone = new DirectClientTransport({
    seed,
    target,
    random: randomBytes,
    mode: 'tunnel',
    endpoint: config.tunnels[0],
    createSocket: () => new WebSocket('ws://127.0.0.1:' + port + '/ws'),
  })
  const client = new RemoteClient(phone)
  const sync: Json[] = []
  client.onSync = (d) => sync.push(d)
  async function release() {
    if (!portHolder.listening) return
    portHolder.close()
    await once(portHolder, 'close')
  }
  async function close() {
    phone.disconnect()
    await release()
    process.env = env
    rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 })
  }
  return { home, cwd, other, dir, seed, id, file, config, phone, sync, release, close, port }
}
const skip = process.env.SKIP_CODEX === '1'
test(
  '旧配置自动恢复全部项目及五项权限，端口占用后重试，手机离线再连接，手动停止和解绑生效',
  { skip, timeout: 50000 },
  async (t) => {
    const x = await fixture()
    let panel: Awaited<ReturnType<typeof openPanel>> | undefined
    t.after(async () => {
      x.phone.disconnect()
      await panel?.close()
      await x.close()
    })
    assert.equal(preferredProject([x.other, x.cwd], x.home, true), x.cwd)
    const pauses: boolean[] = []
    panel = await openPanel(undefined, false, true, (value) => pauses.push(value))
    assert(panel.autoStart())
    assert(!panel.autoStart())
    let state: Json = {}
    const connectUI = async () => {
      const u = new URL(panel!.url)
      const ws = new WS('ws://' + u.host + '/panel', { origin: u.origin })
      ws.on('message', (data) => {
        const m = JSON.parse(String(data))
        if (m.state) state = m.state
      })
      await once(ws, 'open')
      ws.send(u.hash.slice(1))
      await once(ws, 'message')
      return ws
    }
    const first = await connectUI()
    await wait(() => state.waiting && state.startError)
    assert.equal(state.active, false)
    assert.equal(state.expires, 0)
    first.close()
    await once(first, 'close')
    await x.release()
    x.phone.connect()
    await wait(() => x.sync.some((s) => s.mode !== 'offline'))
    const s = x.sync.at(-1)!
    assert.deepEqual(
      s.workspaces.map((w: Json) => w.path),
      [x.cwd, x.other],
    )
    assert.deepEqual(s.flags, { write: true, history: true, queue: true, files: true, attachments: true })
    assert.equal(s.role, 'operator')
    x.phone.disconnect()
    const before = x.sync.length
    x.phone.connect()
    await wait(() => x.sync.length > before)
    const ws = await connectUI()
    await wait(() => state.connected === 1)
    assert(!state.waiting && state.active && !state.expires)
    ws.send(JSON.stringify({ op: 'stop' }))
    await wait(() => !state.active && !state.waiting)
    assert.deepEqual(pauses, [true])
    ws.send(JSON.stringify({ op: 'revoke', code: fingerprint(x.id) }))
    await wait(() => !state.devices.length)
    assert(!panel.autoStart())
    assert.equal(preferredProject([x.cwd], x.home, true), undefined)
    ws.close()
  },
)
test('手动关闭的权限和自动连接跨启动保留，无配对或配置损坏时不监听', { skip }, async (t) => {
  const x = await fixture()
  t.after(() => x.close())
  rememberProject(x.cwd, x.home)
  assert.equal(preferredProject([x.other], x.home, true), x.cwd)
  for (const raw of [
    '{',
    JSON.stringify({
      ...x.config,
      access: { write: false, history: false, files: false, attachments: false, queue: false },
      autoStart: false,
    }),
  ]) {
    writeFileSync(x.file, raw)
    const panel = await openPanel(undefined, false, true)
    try {
      assert.equal(panel.autoStart(), false)
      const u = new URL(panel.url)
      const ws = new WS('ws://' + u.host + '/panel', { origin: u.origin })
      await once(ws, 'open')
      ws.send(u.hash.slice(1))
      const { state } = JSON.parse(String((await once(ws, 'message'))[0]))
      assert(!state.active && !state.waiting && !state.config.autoStart)
      if (raw !== '{')
        assert(!state.config.autoProjects && Object.values(state.flags).every((a) => a === false))
      ws.close()
    } finally {
      await panel.close()
    }
  }
})
test(
  'Windows 上 Codex 实际加载设置服务后，已配对手机自动同步，退出宿主后断开',
  {
    skip: skip || process.platform !== 'win32' || !existsSync('plugins/codex-remote/bin/settings.mjs'),
    timeout: 50000,
  },
  async (t) => {
    const x = await fixture()
    const db = new DatabaseSync(join(x.home, 'state_99.sqlite'))
    try {
      db.exec(
        "CREATE TABLE projects(id TEXT,position INTEGER,name TEXT);CREATE TABLE project_roots(project_id TEXT,position INTEGER,path TEXT);INSERT INTO projects VALUES ('test',0,'工作室')",
      )
      db.prepare("INSERT INTO project_roots VALUES ('test',0,?),('test',1,?)").run(x.cwd, x.other)
    } finally {
      db.close()
    }
    const opts = discover(x.cwd)
    const launcher = resolve('plugins/codex-remote/bin/settings.mjs')
    writeFileSync(
      join(x.home, 'config.toml'),
      '[mcp_servers.remote_test]\ncommand = ' +
        JSON.stringify(process.execPath) +
        '\nargs = [' +
        JSON.stringify(launcher) +
        ']\n[mcp_servers.remote_test.env]\nCODEX_HOME = ' +
        JSON.stringify(x.home) +
        '\nLOCALAPPDATA = ' +
        JSON.stringify(process.env.LOCALAPPDATA) +
        '\nCODEX_REMOTE_CHILD = "0"\n',
    )
    await x.release()
    const child = spawn(opts.bin, ['app-server', '--listen', 'stdio://'], {
      cwd: x.cwd,
      windowsHide: true,
      env: { ...process.env, CODEX_REMOTE_CHILD: '0' },
    })
    const rpc = new Rpc(child, 'standalone')
    t.after(async () => {
      rpc.close()
      await pause(3000)
      await x.close()
    })
    await rpc.call('initialize', {
      clientInfo: { name: 'remote_test', title: 'test', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    })
    rpc.send({ method: 'initialized' })
    await rpc.call('thread/start', { cwd: x.cwd, sandbox: 'read-only', ephemeral: true })
    const status = await rpc.call('mcpServerStatus/list', { limit: 100 })
    assert(status.data.some((d: Json) => d.name === 'remote_test' && d.tools.open_config))
    x.phone.connect()
    await wait(() => x.sync.length, 12000)
    assert.equal(x.sync[0].workspaces.length, 2)
    assert.equal(x.sync[0].workspace, '工作室')
    assert.deepEqual(
      x.sync[0].workspaces.map((w: Json) => w.name),
      ['工作室', '工作室'],
    )
    const before = x.sync[0].workspaces.map((w: Json) => w.id)
    const rename = new DatabaseSync(join(x.home, 'state_99.sqlite'))
    try {
      rename.exec("UPDATE projects SET name='工作室 2'")
    } finally {
      rename.close()
    }
    await wait(() => x.sync.at(-1)?.workspace === '工作室 2', 24000)
    assert.deepEqual(
      x.sync.at(-1)?.workspaces.map((w: Json) => w.id),
      before,
    )
    rpc.close()
    await wait(() => x.phone.getStatus() !== 'online', 8000)
  },
)
