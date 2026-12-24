import { connect, discover, powershell, windows } from '../../packages/codex-adapter/runtime.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
const opts = discover(process.env.REMOTE_WORKSPACE || '.')
function configHash() {
  try {
    return createHash('sha256')
      .update(readFileSync(join(opts.home, 'config.toml')))
      .digest('hex')
  } catch {
    return null
  }
}
const before = configHash()
console.log({
  bin: opts.bin,
  version: opts.version,
  home: opts.home,
  workspace: opts.cwd,
  configReadable: !!before,
  elevated: windows
    ? powershell(
        '[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
      ).stdout?.trim()
    : process.getuid?.() === 0,
})
for (const mode of ['managed', 'standalone']) {
  const rpc = await connect(opts, mode).catch(() => null)
  if (!rpc) {
    console.log(mode, '控制接口不可用')
    if (mode === 'standalone') process.exitCode = 1
    continue
  }
  try {
    const { config } = await rpc.call('config/read', { includeLayers: false })
    const provider = config.model_provider || 'openai'
    const { data } = await rpc.call('thread/list', {
      limit: 50,
      modelProviders: [],
      sourceKinds: ['cli', 'vscode', 'appServer', 'exec'],
    })
    const loaded = await rpc.call('thread/loaded/list', {})
    console.log({
      mode,
      handshake: true,
      provider,
      customEndpointConfigured: !!config.model_providers?.[provider]?.base_url,
      visibleHistorySample: data.length,
      sources: [...new Set(data.map((t: any) => (typeof t.source === 'string' ? t.source : 'other')))],
      loadedSample: loaded.data.length,
      desktopActiveControl: '未证实',
    })
    if (mode === 'standalone') {
      const test = await rpc.call('thread/start', {
        cwd: opts.cwd,
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandbox: 'read-only',
        ephemeral: true,
      })
      console.log({
        ephemeralThread: !!test.thread.id,
        providerMatches: test.modelProvider === provider,
        sandbox: test.sandbox.type,
        approval: test.approvalPolicy,
      })
      await rpc.call('thread/unsubscribe', { threadId: test.thread.id }).catch(() => {})
    }
  } catch (e) {
    console.error(mode, (e as Error).message)
    process.exitCode = 1
  } finally {
    rpc.close()
  }
}
const unchanged = before === configHash()
console.log({ configUnchanged: unchanged })
if (!unchanged) process.exitCode = 1
