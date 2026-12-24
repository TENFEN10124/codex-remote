import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { fixture } from './fixture.ts'
import { Agent } from '../apps/desktop-agent/agent.ts'
import { Store } from '../apps/desktop-agent/store.ts'
import { DirectAgentTransport } from '../packages/protocol/direct.ts'
import { connect } from '../packages/codex-adapter/runtime.ts'
import { fingerprint } from '../packages/crypto/index.ts'

const root = join(import.meta.dirname, '../apps/mobile/dist')
if (!existsSync(join(root, 'index.html'))) throw Error('先运行 npm run bundle 生成预览')
const web = createServer((req, res) => {
  const path = (req.url || '').split('?')[0]
  const html = path === '/'
  const brand = /^\/assets\/assets\/brand\.[a-f0-9]{32}\.png$/.test(path)
  const favicon = path === '/favicon.ico'
  if (!html && !brand && !favicon && !/^\/_expo\/static\/js\/web\/[\w-]+\.js$/.test(path)) {
    res.writeHead(404).end()
    return
  }
  try {
    const body = readFileSync(join(root, html ? 'index.html' : path))
    res
      .writeHead(200, {
        'content-type': html
          ? 'text/html; charset=utf-8'
          : brand
            ? 'image/png'
            : favicon
              ? 'image/x-icon'
              : 'application/javascript',
        'cache-control': 'no-store',
        'x-frame-options': 'DENY',
      })
      .end(body)
  } catch {
    res.writeHead(404).end()
  }
})
web.listen(0, '127.0.0.1')
await once(web, 'listening')
const address = web.address()
if (!address || typeof address === 'string') throw Error()

const env = await fixture('本机演示成功。任务已通过加密直连到达 Codex，当前回复来自本地模拟服务。')
const store = new Store()
const link = new DirectAgentTransport({ host: '127.0.0.1', port: 0, seed: randomBytes(32) })
const agent = new Agent(env.opts, link, store)
const rpc = await connect(env.opts, 'standalone')
agent.attach(rpc)
await link.listen()
const rl = createInterface({ input: process.stdin, output: process.stdout })
console.log('本地隔离演示 · 仅当前电脑 · 模拟回复')
console.log('打开 http://127.0.0.1:' + address.port + ' 选择「粘贴配对信息」。')
const pair = () => console.log(JSON.stringify(agent.pair()))
pair()
agent.onCandidate = (id) => console.log('请核对指纹，输入 allow ' + fingerprint(id) + ' 绑定此演示设备。')
console.log('输入 pair 换码，quit 退出并清理。')
rl.on('line', (line) => {
  const [cmd, id] = line.trim().split(/\s+/)
  if (cmd === 'pair') pair()
  if (cmd === 'allow') console.log(agent.authorize(id, 'operator') ? '配对成功' : '核对失败')
  if (cmd === 'quit') rl.close()
})
rl.once('close', async () => {
  rpc.close()
  web.closeAllConnections()
  web.close()
  await link.close()
  await env.close()
  store.close()
})
process.once('SIGINT', () => rl.close())
