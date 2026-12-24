import { parseArgs } from 'node:util'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { createServer, createConnection } from 'node:net'
import { once } from 'node:events'
import { windows, powershell } from '../../packages/codex-adapter/runtime.ts'
import { openPanel } from './panel.ts'
import { codexHome, preferredProject, scanProjects } from './projects.ts'
import { privatePath } from './store.ts'

const { values } = parseArgs({
  options: {
    workspace: { type: 'string' },
    settings: { type: 'boolean' },
    background: { type: 'boolean' },
    host: { type: 'string' },
  },
})
if (!windows) throw Error('请使用 Windows 打开配置面板')
const host = Number(values.host)
const hosted = Number.isSafeInteger(host) && host > 0 && host <= 0xffffffff
if (values.background && !hosted) throw Error('缺少 Codex 主进程')
const check = powershell(
  '$admin=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator); if ($admin) {exit 1}; ' +
    (hosted
      ? '$p=Get-CimInstance Win32_Process -Filter "ProcessId=' +
        host +
        '"; if ($p.Name -ne "codex.exe" -or $p.CommandLine -notmatch "\\bapp-server\\b") {exit 2}; ' +
        '$parent=Get-CimInstance Win32_Process -Filter ("ProcessId=" + $p.ParentProcessId); if ($parent.Name -eq "node.exe" -and $parent.CommandLine -match "(panel|agent|doctor|selftest|main|panel-main)\\.(mjs|ts)\\b") {exit 3}; Write-Output $p.CreationDate.Ticks; '
      : '') +
    'Write-Output OK',
)
const result = check.stdout?.trim().split(/\s+/) || []
if (check.status !== 0 || result.pop() !== 'OK' || (hosted && !/^\d+$/.test(result[0])))
  throw Error('请使用普通用户从 Codex 打开面板')
// A new settings transport in the same desktop session must respect an explicit stop.
const controlDir = privatePath('control', codexHome())
const pauseFile = join(controlDir, 'paused.txt')
const sessionId = host + '-' + result[0]
function paused() {
  if (!hosted) return false
  try {
    return readFileSync(pauseFile, 'utf8') === sessionId
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}
function markPaused(value: boolean) {
  if (!hosted) return
  try {
    mkdirSync(controlDir, { recursive: true, mode: 0o700 })
    writeFileSync(pauseFile, value ? sessionId : '', { mode: 0o600 })
  } catch {
    console.error('无法保存本次暂停状态')
  }
}

function ready() {
  if (process.send && process.connected) process.send('ready')
}
function openBrowser(url: string) {
  return (
    powershell('Start-Process -FilePath ([Console]::In.ReadToEnd().Trim()) -ErrorAction Stop', url).status ===
    0
  )
}

// The owner opens its own browser. The pipe never carries credentials, URLs,
// project paths, network configuration or remote-control commands.
const scope = createHash('sha256').update(controlDir.toLowerCase()).digest('hex').slice(0, 32)
const pipe = '\\\\.\\pipe\\codex-remote-' + scope
async function main() {
  let cwd = values.workspace ? resolve(values.workspace) : undefined
  if (values.background) {
    // Do not hold the panel's control pipe while the project registry is busy.
    for (let attempt = 0; ; attempt++) {
      process.kill(host, 0)
      if (paused()) return
      const catalog = scanProjects()
      if (!catalog.failed) {
        cwd = preferredProject(catalog.paths, codexHome(), true)
        if (!cwd) return
        break
      }
      if (attempt >= 5) return
      await new Promise((r) => setTimeout(r, 3000))
    }
  }
  const server = createServer()
  let panel: Awaited<ReturnType<typeof openPanel>> | undefined
  let watch: NodeJS.Timeout | undefined
  const finish = () => {
    clearInterval(watch)
    server.close()
  }
  server.on('connection', (socket) => {
    socket.on('error', () => socket.destroy())
    socket.setTimeout(5000, () => socket.destroy())
    socket.once('data', (data) => {
      const op = String(data)
      if (!panel) {
        socket.end('retry')
        return
      }
      const running = panel
      const ok =
        (op === 'settings' || op === 'panel') &&
        running.prepareOpen(op === 'settings') &&
        openBrowser(running.url)
      socket.end(ok ? 'ok' : 'error')
    })
  })
  try {
    server.listen(pipe)
    await once(server, 'listening')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e
    if (values.background) return
    for (let i = 0; i < 40; i++) {
      const client = createConnection(pipe)
      client.setTimeout(15000, () => client.destroy(Error('面板响应超时')))
      client.on('connect', () => client.write(values.settings ? 'settings' : 'panel'))
      const [reply] = await once(client, 'data')
      client.destroy()
      if (String(reply) === 'retry') {
        await new Promise((r) => setTimeout(r, 250))
        continue
      }
      if (String(reply) !== 'ok') throw Error('无法重新打开面板')
      ready()
      return
    }
    throw Error('面板正在初始化')
  }
  try {
    const running = (panel = await openPanel(cwd, values.settings, hosted, markPaused))
    running.onClose(finish)
    process.once('SIGINT', () => void running.close())
    process.once('SIGTERM', () => void running.close())
    if (hosted) {
      watch = setInterval(() => {
        try {
          process.kill(host, 0)
        } catch {
          void running.close()
        }
      }, 2000)
    }
    if (values.background) {
      if (paused() || !running.autoStart()) await running.close()
      return
    }
    if (hosted && !paused()) running.autoStart()
    if (!openBrowser(running.url)) throw Error('无法打开默认浏览器')
    ready()
    if (!process.send) console.log('Codex Remote 面板已打开。请保持此窗口运行，按 Ctrl+C 退出。')
  } catch (e) {
    if (panel) await panel.close()
    else finish()
    throw e
  }
}
await main()
