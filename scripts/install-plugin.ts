import { execFileSync } from 'node:child_process'
import { realpathSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { resolve, relative } from 'node:path'
import { discover } from '../packages/codex-adapter/runtime.ts'
const root = realpathSync(resolve(import.meta.dirname, '..'))
const market = 'codex-remote-local'
const selector = 'codex-remote@' + market
const { bin, home } = discover(root)
const run = (...args: string[]) =>
  execFileSync(bin, ['plugin', ...args], { encoding: 'utf8', windowsHide: true, timeout: 60000 })
const markets = JSON.parse(run('marketplace', 'list', '--json')).marketplaces
const current = markets.find((m: { name: string }) => m.name === market)
if (current && relative(realpathSync.native(current.root), realpathSync.native(root)) !== '')
  throw Error('已注册同名市场，请从原目录更新插件。原目录为 ' + current.root)
if (!current) run('marketplace', 'add', root)
const source = resolve(root, 'plugins/codex-remote')
const manifest = JSON.parse(readFileSync(resolve(source, '.codex-plugin/plugin.json'), 'utf8'))
const cache = resolve(home, 'plugins/cache', market, 'codex-remote', manifest.version)
function matches(sourceDir: string, targetDir: string): boolean {
  if (!existsSync(targetDir)) return false
  return readdirSync(sourceDir, { withFileTypes: true }).every((entry) => {
    const src = resolve(sourceDir, entry.name),
      dest = resolve(targetDir, entry.name)
    return entry.isDirectory()
      ? matches(src, dest)
      : entry.isFile() && existsSync(dest) && readFileSync(src).equals(readFileSync(dest))
  })
}
function enabled() {
  const installed = JSON.parse(run('list', '--marketplace', market, '--json')).installed
  const plugin = installed.find((p: { pluginId: string }) => p.pluginId === selector)
  return plugin?.installed && plugin.enabled && plugin.version === manifest.version
}
// An active MCP server can keep its cache directory open on Windows.
if (!enabled() || !matches(source, cache)) run('add', selector)
if (!enabled()) throw Error('插件没有启用或版本未更新，请检查 Codex 插件设置。')
if (existsSync(cache) && !matches(source, cache)) throw Error('缓存仍为旧文件。请完全退出 Codex 后重新安装。')
console.log('已安装并启用 Codex Remote ' + manifest.version)
console.log(
  '请保留此目录。进入 Codex 插件管理，选择 Codex Remote，在设置中点击“打开配置”。若未显示，请完全退出后重新打开 Codex。也可以双击 Panel.cmd。',
)
