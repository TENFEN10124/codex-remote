import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, isAbsolute, delimiter, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { EventEmitter } from 'node:events'

export type Json = Record<string, any>
export type Runtime = 'managed' | 'standalone'
export type Options = { bin: string; home: string; cwd: string; version: string }
export const windows = process.platform === 'win32'
export function powershell(command: string, input?: string) {
  const exe = join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  return spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 8000,
    input,
  })
}

export function discover(
  dir: string,
  override = process.env.CODEX_BIN,
  home = process.env.CODEX_HOME,
): Options {
  const cwd = realpathSync.native(resolve(dir))
  const name = windows ? 'codex.exe' : 'codex'
  if (override && !isAbsolute(override)) throw Error('CODEX_BIN 必须为绝对路径')
  const paths = (process.env.PATH || '').split(delimiter).filter(isAbsolute)
  const candidates = override
    ? [override]
    : [
        ...paths.map((p) => join(p, name)),
        join(homedir(), '.local', 'bin', name),
        join(homedir(), '.codex', 'bin', name),
      ]
  if (!override && windows) {
    for (const p of paths)
      for (const arch of ['x86_64-pc-windows-msvc', 'aarch64-pc-windows-msvc']) {
        const pkg = join(p, 'node_modules', '@openai', 'codex')
        for (const root of [
          pkg,
          join(
            pkg,
            'node_modules',
            '@openai',
            arch.startsWith('x86') ? 'codex-win32-x64' : 'codex-win32-arm64',
          ),
        ])
          candidates.push(join(root, 'vendor', arch, 'codex', name))
      }
    if (!candidates.some((p) => existsSync(p))) {
      const root = powershell(
        '(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation',
      ).stdout?.trim()
      if (root) candidates.push(join(root, 'app', 'resources', name))
    }
  }
  for (const bin of candidates) {
    if (!existsSync(bin)) continue
    const result = spawnSync(bin, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 6000, cwd })
    if (result.status === 0 && /^codex(-cli)? [\d.]+/.test(result.stdout))
      return { bin, home: resolve(home || join(homedir(), '.codex')), cwd, version: result.stdout.trim() }
  }
  throw Error('找不到可执行的 Codex。请设置 CODEX_BIN 指向 codex.exe')
}

export function launch(opts: Options, args: string[]) {
  return spawn(opts.bin, args, {
    cwd: opts.cwd,
    windowsHide: true,
    shell: false,
    env: { ...process.env, CODEX_HOME: opts.home, CODEX_REMOTE_CHILD: '1' },
  })
}
// Only classify an explicit resume rejection. Never expose raw RPC messages to the phone.
export class ThreadInUse extends Error {}
export class Rpc extends EventEmitter {
  child: ChildProcessWithoutNullStreams
  mode: Runtime
  private seq = 0
  private pending = new Map<
    number,
    { method: string; resolve: (r: Json) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >()
  closed = false
  constructor(child: ChildProcessWithoutNullStreams, mode: Runtime) {
    super()
    this.mode = mode
    this.child = child
    child.stderr.resume() // Never forward diagnostics containing provider data.
    child.once('error', () => this.close())
    child.once('exit', () => this.close())
    child.stdin.on('error', () => this.close())
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('close', () => this.close())
    lines.on('line', (line) => {
      if (this.closed) return
      let msg: Json
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (!msg || typeof msg !== 'object') return
      if (msg.method) {
        this.emit(msg.id == null ? 'notification' : 'request', msg)
        return
      }
      const job = this.pending.get(msg.id)
      if (!job) return
      this.pending.delete(msg.id)
      clearTimeout(job.timer)
      if (
        job.method === 'thread/resume' &&
        msg.error?.code === -32600 &&
        typeof msg.error.message === 'string' &&
        /\balready has an active writer\b/i.test(msg.error.message)
      ) {
        job.reject(
          new ThreadInUse(
            '电脑上的 Codex 正在占用原会话，消息未发送。可在原会话释放后重试，或从会话底部创建分支。',
          ),
        )
      } else if (msg.error) job.reject(Error('Codex RPC ' + msg.error.code))
      else job.resolve(msg.result ?? {})
    })
  }
  send(obj: Json) {
    if (this.closed) throw Error('Codex 进程已断开')
    this.child.stdin.write(JSON.stringify(obj) + '\n')
  }
  call(method: string, params: Json = {}, timeout = 30000): Promise<Json> {
    if (this.closed || this.pending.size >= 64) return Promise.reject(Error('Codex 暂不可用'))
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(Error(method + ' 超时'))
      }, timeout)
      this.pending.set(id, { method, resolve, reject, timer })
      this.send({ id, method, params })
    })
  }
  close() {
    if (this.closed) return
    this.closed = true
    for (const job of this.pending.values()) {
      clearTimeout(job.timer)
      job.reject(Error('Codex 进程已断开'))
    }
    this.pending.clear()
    this.child.stdin.end()
    const child = this.child
    setTimeout(() => {
      if (child.exitCode === null && !child.killed) child.kill()
    }, 1800).unref()
    this.emit('offline')
  }
}
export class AppServerAdapter {
  args = ['app-server', '--listen', 'stdio://']
  mode: Runtime = 'standalone'
  async open(opts: Options, queue = false) {
    const rpc = new Rpc(launch(opts, this.args), this.mode)
    try {
      await rpc.call(
        'initialize',
        {
          clientInfo: { name: 'codex_remote', title: 'Codex Remote', version: '0.4.3' },
          capabilities: { experimentalApi: queue, requestAttestation: false },
        },
        this.mode === 'managed' ? 5500 : 20000,
      )
      rpc.send({ method: 'initialized' })
      return rpc
    } catch (e) {
      rpc.close()
      throw e
    }
  }
}
export class DesktopAdapter extends AppServerAdapter {
  override args = ['app-server', 'proxy']
  override mode: Runtime = 'managed'
}
export async function connect(opts: Options, mode = 'auto', queue = false) {
  if (mode !== 'standalone') {
    try {
      return await new DesktopAdapter().open(opts, queue)
    } catch {
      if (mode !== 'auto') throw Error('托管 App Server 控制接口不可用')
    }
  }
  return new AppServerAdapter().open(opts, queue)
}
