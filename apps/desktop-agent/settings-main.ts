import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { respond } from './settings.ts'

const version = JSON.parse(
  readFileSync(join(import.meta.dirname, '../.codex-plugin/plugin.json'), 'utf8'),
).version
const panelPath = join(import.meta.dirname, 'panel.mjs')
const host = ['--host', String(process.ppid)]
let initialized = false
function startBackground() {
  if (initialized || process.platform !== 'win32' || process.env.CODEX_REMOTE_CHILD === '1') return
  initialized = true
  // Run independently of the settings transport, but only for this Codex host's lifetime.
  const child = spawn(process.execPath, [panelPath, '--background', ...host], {
    windowsHide: true,
    detached: true,
    stdio: 'ignore',
  })
  child.on('error', () => console.error('Codex Remote 后台启动失败，请打开配置检查。'))
  child.unref()
}
// The panel should outlive the short-lived settings connection. Only a ready signal crosses IPC.
function launch() {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [panelPath, '--settings', ...host], {
      windowsHide: true,
      detached: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    const timer = setTimeout(() => finish(false), 20000)
    let done = false
    function finish(ready: boolean) {
      if (done) return
      done = true
      clearTimeout(timer)
      if (child.connected) child.disconnect()
      if (!ready && child.exitCode === null) child.kill()
      child.unref()
      if (ready) resolve()
      else reject(Error('面板启动失败'))
    }
    child.once('message', (m) => finish(m === 'ready'))
    child.once('error', () => finish(false))
    child.once('exit', () => finish(false))
  })
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let request: unknown
  try {
    request = JSON.parse(line)
  } catch {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }))
    continue
  }
  if (
    request &&
    typeof request === 'object' &&
    'method' in request &&
    (request.method === 'initialize' ||
      request.method === 'server/discover' ||
      request.method === 'tools/list')
  )
    startBackground()
  const response = await respond(request, version, launch)
  if (response) console.log(JSON.stringify(response))
}
