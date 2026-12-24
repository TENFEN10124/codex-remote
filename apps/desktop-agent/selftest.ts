import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { connect, discover, type Rpc } from '../../packages/codex-adapter/runtime.ts'
import { fingerprint, identity } from '../../packages/crypto/index.ts'
import { DirectAgentTransport } from '../../packages/protocol/direct.ts'
import { DirectClientTransport } from '../../packages/protocol/transport.ts'
import { RemoteClient } from '../../packages/protocol/client.ts'
import { scanProjects } from './projects.ts'
import { Agent } from './agent.ts'
import { Store } from './store.ts'

const temp = mkdtempSync(join(tmpdir(), 'codex-remote-check-'))
const link = new DirectAgentTransport({ host: '127.0.0.1', port: 0, seed: randomBytes(32) })
const store = new Store()
let rpc: Rpc | undefined
let phone: DirectClientTransport | undefined
let stage = '启动隔离环境'
async function until(ready: () => boolean) {
  const end = Date.now() + 8000
  while (!ready()) {
    if (Date.now() > end) throw Error('超时')
    await pause(30)
  }
}
try {
  const home = join(temp, 'home'),
    cwd = join(temp, 'project')
  mkdirSync(home)
  mkdirSync(cwd)
  const opts = discover(cwd, undefined, home)
  stage = 'Codex App Server 握手'
  rpc = await connect(opts, 'standalone')
  console.log('通过 · ' + stage + ' · ' + opts.version)
  stage = '本机加密配对和只读同步'
  await link.listen()
  // App Server creates its own empty registry on startup. Keep the simulated
  // desktop's project list separate so registry precedence matches production.
  const desktopHome = join(temp, 'desktop')
  mkdirSync(desktopHome)
  const label = '项目显示名'
  writeFileSync(
    join(desktopHome, '.codex-global-state.json'),
    JSON.stringify({ 'local-projects': [{ name: label, rootPaths: [opts.cwd] }] }),
  )
  const agent = new Agent(opts, link, store, {}, [], scanProjects(desktopHome).names)
  agent.attach(rpc)
  const invite = agent.pair()
  const seed = randomBytes(32),
    id = identity(seed)
  phone = new DirectClientTransport({
    mode: invite.mode,
    endpoint: invite.endpoint,
    seed,
    target: invite.agent,
    random: randomBytes,
    createSocket: (url) => new WebSocket(url),
  })
  const client = new RemoteClient(phone, invite.token)
  let synced = false,
    revoked = false
  let nameMatched = false
  agent.onCandidate = (candidate) => {
    if (candidate === id) agent.authorize(fingerprint(id), 'viewer')
  }
  client.onSync = (data) => {
    nameMatched =
      data.workspace === label && data.workspaces?.[0]?.name === label && data.workspaces[0].path === opts.cwd
    synced = data.mode === 'standalone' && data.role === 'viewer'
  }
  client.onRevoked = () => {
    revoked = true
  }
  phone.connect()
  await until(() => synced)
  const result = await client.call({ type: 'codex.thread.list', payload: {} })
  if (!Array.isArray(result.threads)) throw Error()
  console.log('通过 · ' + stage)
  stage = '工作区自定义名称与原路径同步'
  if (!nameMatched) throw Error()
  console.log('通过 · ' + stage)
  stage = '撤销临时设备'
  if (!agent.revoke(fingerprint(id)) || store.role(id)) throw Error()
  await until(() => revoked && !agent.online.size)
  console.log('通过 · ' + stage)
} catch {
  console.error('未通过 · ' + stage)
  process.exitCode = 1
} finally {
  phone?.disconnect()
  await link.close()
  rpc?.close()
  store.close()
  if (rpc) await pause(500)
  rmSync(temp, { force: true, recursive: true, maxRetries: 10, retryDelay: 200 })
}
if (!process.exitCode) console.log('自测完成。仅使用本机回环连接和临时项目，未提交模型任务，测试端口已关闭。')
