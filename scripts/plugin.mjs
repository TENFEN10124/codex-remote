import { build } from 'esbuild'
import { join, dirname } from 'node:path'
import { cpSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
const root = join(import.meta.dirname, '..')
const dest = join(root, 'plugins/codex-remote/bin')
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
for (const file of [
  'apps/mobile/package.json',
  'apps/mobile/app.json',
  'plugins/codex-remote/.codex-plugin/plugin.json',
]) {
  const metadata = JSON.parse(readFileSync(join(root, file), 'utf8'))
  if ((metadata.expo ?? metadata).version !== version) throw Error('版本号不一致，请核对 ' + file)
}
cpSync(join(root, 'apps/mobile/assets/icon.png'), join(dest, '../assets/icon.png'))
const output = await build({
  entryPoints: {
    settings: 'apps/desktop-agent/settings-main.ts',
    panel: 'apps/desktop-agent/panel-main.ts',
    agent: 'apps/desktop-agent/main.ts',
    doctor: 'apps/desktop-agent/doctor.ts',
    selftest: 'apps/desktop-agent/selftest.ts',
  },
  absWorkingDir: root,
  outdir: dest,
  outExtension: { '.js': '.mjs' },
  platform: 'node',
  format: 'esm',
  target: 'node24',
  bundle: true,
  metafile: true,
  legalComments: 'eof',
  banner: {
    js: "import{createRequire as __createRequire}from'node:module';const require=__createRequire(import.meta.url);",
  },
})
await build({
  entryPoints: ['scripts/install-plugin.ts'],
  absWorkingDir: root,
  outfile: join(root, 'dist/install.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node24',
})
cpSync(join(root, 'apps/desktop-agent/ui'), join(dest, 'ui'), { recursive: true })
const notices = new Map()
for (const source of Object.keys(output.metafile.inputs)) {
  if (!source.includes('node_modules/')) continue
  let path = dirname(join(root, source))
  while (path !== root && dirname(path) !== path) {
    const f = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENSE-MIT', 'license', 'LICENSE-MIT.txt'].find(
      (file) => existsSync(join(path, file)),
    )
    if (f) {
      notices.set(path.slice(root.length + 1), readFileSync(join(path, f), 'utf8'))
      break
    }
    path = dirname(path)
  }
}
writeFileSync(
  join(dest, 'THIRD-PARTY.txt'),
  [...notices.entries()].map(([name, data]) => name + '\n' + data).join('\n\n'),
)
console.log('Codex Remote plugin built in', dest)
