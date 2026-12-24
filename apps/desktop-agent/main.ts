import { parseArgs } from 'node:util'
import { join, resolve, relative, parse, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { createInterface as promptInterface } from 'node:readline/promises'
import QRCode from 'qrcode'
import { windows, powershell, discover, connect } from '../../packages/codex-adapter/runtime.ts'
import { fingerprint } from '../../packages/crypto/index.ts'
import { DirectAgentTransport, localNetworks } from '../../packages/protocol/direct.ts'
import { tunnelEndpoint, type Role } from '../../packages/protocol/index.ts'
import { getSeed, Store, privateDir } from './store.ts'
import { scanProjects } from './projects.ts'
import { Agent } from './agent.ts'

const { values: v } = parseArgs({
  options: {
    choose: { type: 'boolean' },
    workspace: { type: 'string' },
    lan: { type: 'string' },
    tunnel: { type: 'string', multiple: true },
    port: { type: 'string', default: '8787' },
    mode: { type: 'string', default: 'auto' },
    history: { type: 'boolean' },
    queue: { type: 'boolean' },
    write: { type: 'boolean' },
    attachments: { type: 'boolean' },
    files: { type: 'boolean' },
    cli: { type: 'boolean' },
  },
})
const addresses = localNetworks().map((i) => i.address)
if (v.choose) {
  if (v.lan !== undefined || v.tunnel !== undefined) throw Error('交互选择无需同时指定连接参数')
  const input = promptInterface({ input: process.stdin, output: process.stdout })
  const ask = async (prompt: string) => (await input.question(prompt)).trim()
  try {
    console.log('Codex Remote · 直连设置')
    v.workspace ??= (await ask('项目目录（可拖入文件夹）> ')).replace(/^"(.+)"$/, '$1')
    if (!v.workspace) throw Error('请指定项目目录')
    const mode = await ask('1 局域网直连    2 自选穿透隧道  > ')
    if (mode === '1') {
      if (!addresses.length) throw Error('没有可用的局域网 IPv4 地址')
      addresses.forEach((ip, i) => console.log(i + 1, ip))
      const index = await ask('请选择与手机同网段的地址编号 > ')
      v.lan = addresses[Number(index) - 1]
      if (!v.lan) throw Error('网卡编号无效')
    } else if (mode === '2') {
      console.log('请先在自己的隧道工具中启用 WebSocket 转发。支持 HTTPS 或 WSS 域名、端口和路径。')
      v.tunnel = []
      for (;;) {
        const url = await ask(v.tunnel.length ? '添加另一条隧道，或直接回车继续 > ' : '隧道入口地址 > ')
        if (!url && v.tunnel.length) break
        try {
          v.tunnel.push(tunnelEndpoint(url))
        } catch (e) {
          console.log((e as Error).message)
        }
      }
    } else throw Error('请选择 1 或 2')
    v.port = (await ask('本地监听端口（回车使用 ' + v.port + '）> ')) || v.port
  } finally {
    input.close()
  }
}
if (!v.workspace || !['auto', 'managed', 'standalone', 'cli'].includes(v.mode))
  throw Error('请指定 --workspace 项目目录，模式可选 auto | managed | standalone | cli')
if (v.lan !== undefined && v.tunnel !== undefined) throw Error('请只选择 --lan 或 --tunnel')
const tunnels = v.tunnel ? [...new Set(v.tunnel.map(tunnelEndpoint))] : undefined
if (
  windows
    ? powershell(
        '[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
      ).stdout?.trim() !== 'False'
    : process.getuid?.() === 0
)
  throw Error('请以普通用户身份启动')
const opts = discover(resolve(v.workspace))
const dir = privateDir(opts.cwd, opts.home)
const inside = (root: string, path: string) => {
  const rel = relative(root, path)
  return rel !== '..' && !rel.startsWith('..' + sep) && !parse(rel).root
}
if (
  inside(opts.cwd, opts.home) ||
  inside(opts.cwd, dir) ||
  inside(opts.home, opts.cwd) ||
  inside(dir, opts.cwd)
)
  throw Error('请选择独立的项目目录')
const store = new Store(join(dir, 'registry.sqlite'))
if (!v.tunnel && !v.lan && addresses.length !== 1)
  throw Error(
    '请用 --lan 指定局域网地址，可选 ' + (addresses.join('、') || '无，请连接局域网或指定 --tunnel'),
  )
const host = v.tunnel !== undefined ? '127.0.0.1' : (v.lan ?? addresses[0])
if (!/^[1-9]\d{0,4}$/.test(v.port) || Number(v.port) > 65535) throw Error('端口范围为 1 至 65535')
if (v.lan === '127.0.0.1') throw Error('请选择局域网网卡地址')
const transport = new DirectAgentTransport({
  host,
  port: Number(v.port),
  tunnels,
  seed: getSeed(dir),
})
const { history, write, files } = v
const agent = new Agent(
  opts,
  transport,
  store,
  {
    history,
    write,
    files,
    attachments: v.attachments,
    queue: v.queue,
    cli: v.cli || v.mode === 'cli',
  },
  [],
  scanProjects(opts.home).names,
)
let stopping = false
let restart: NodeJS.Timeout | undefined
async function boot() {
  if (v.mode === 'cli') return
  const rpc = await connect(opts, v.mode, v.queue)
  if (stopping) {
    rpc.close()
    return
  }
  agent.attach(rpc)
  console.log('Codex', opts.version, rpc.mode)
  rpc.once('offline', () => {
    if (stopping) return
    console.error('Codex 已离线，将尝试重新连接。不会重发任务。')
    retry()
  })
}
function retry() {
  restart = setTimeout(
    () =>
      void boot().catch(() => {
        if (!stopping) retry()
      }),
    5000,
  )
}
await transport.listen()
try {
  await boot()
} catch (e) {
  await transport.close()
  store.close()
  throw e
}
// The CLI shares only the explicitly selected root.
const refreshNames = setInterval(() => {
  const catalog = scanProjects(opts.home)
  if (!catalog.failed) agent.updateProjects([], catalog.names)
}, 15000)
console.log(transport.mode === 'lan' ? '局域网直连' : '隧道直连', transport.endpoint)
if (tunnels) {
  tunnels.forEach((url, i) => console.log('pair ' + (i + 1), url))
  console.log(
    '每个隧道请开启 WebSocket，转发到 http://127.0.0.1:' +
      transport.port +
      '，可保留路径或改写到 /ws。输入 pair 默认选择第 1 个入口。',
  )
}
console.log('工作区', opts.cwd, write ? '可写' : '只读', history ? '包含同目录历史' : '仅远程会话')
console.log('命令  pair · devices · allow 指纹 viewer|operator · revoke 指纹 · quit')
const rl = createInterface({ input: process.stdin, output: process.stdout })
rl.on('line', (line) => {
  const [cmd, id, role] = line.trim().split(/\s+/)
  if (cmd === 'pair') {
    const endpoint =
      id === undefined ? transport.endpoint : /^[1-9]\d*$/.test(id) ? tunnels?.[Number(id) - 1] : undefined
    if (!endpoint || role) return console.log('请使用 pair 或 pair 隧道编号')
    console.log('配对入口', endpoint)
    const payload = JSON.stringify(agent.pair(endpoint))
    void QRCode.toString(payload, { type: 'terminal', small: true, errorCorrectionLevel: 'L' }).then((qr) =>
      console.log(qr, '\n120 秒内扫码或手动粘贴，勿转发\n', payload),
    )
  } else if (cmd === 'devices')
    console.table(
      store
        .devices()
        .map((d) => ({ device: fingerprint(d.id), role: d.role, online: agent.online.has(d.id) })),
    )
  else if (cmd === 'allow')
    console.log(agent.authorize(id, role as Role) ? '已授权' : '指纹、权限或有效期不符')
  else if (cmd === 'revoke') console.log(agent.revoke(id) ? '已撤销' : '未找到设备')
  else if (cmd === 'quit') stop()
})
function stop() {
  if (stopping) return
  stopping = true
  clearTimeout(restart)
  clearInterval(refreshNames)
  rl.close()
  void transport.close()
  agent.sessions?.rpc.close()
  agent.cli.running?.kill()
  setTimeout(() => process.exit(0), 2200).unref()
}
rl.on('close', stop)
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
