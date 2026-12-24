import './plugin.mjs'
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
const root = join(import.meta.dirname, '..')
process.chdir(root)
if (!existsSync('apps/mobile/dist/index.html')) throw Error('请先 npm run bundle')
await build({
  entryPoints: { demo: 'scripts/demo.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  platform: 'node',
  format: 'esm',
  target: 'node24',
  bundle: true,
  legalComments: 'eof',
  banner: { js: "import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);" },
})
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
const licenses = []
for (const [dir, pkg] of Object.entries(lock.packages)) {
  if (!dir.includes('node_modules/') || !existsSync(dir) || pkg.link) continue
  const files = readdirSync(dir, { withFileTypes: true }).filter(
    (v) => v.isFile() && /^(license|licence|copyright|notice)(\..*|-.*)?$/i.test(v.name),
  )
  licenses.push(
    [
      dir + '@' + pkg.version + '   ' + (pkg.license || ''),
      ...files.map((f) => readFileSync(join(dir, f.name), 'utf8')),
    ].join('\n'),
  )
}
writeFileSync('dist/NOTICES.txt', licenses.join('\n\n'))
const paths = [
  '.agents',
  '.gitignore',
  '.gitattributes',
  '.prettierrc.json',
  'apps/desktop-agent',
  'apps/mobile/App.tsx',
  'apps/mobile/withLan.cjs',
  'apps/mobile/withLaunchIcon.cjs',
  'apps/mobile/assets',
  'apps/mobile/app.json',
  'apps/mobile/index.ts',
  'apps/mobile/package.json',
  'apps/mobile/tsconfig.json',
  'apps/mobile/src',
  'apps/mobile/eas.json',
  'apps/mobile/dist',
  'docs/advanced.md',
  'THIRD_PARTY.md',
  'docs/protocol.md',
  'docs/mobile.md',
  'docs/security.md',
  'docs/verification.md',
  'package.json',
  'package-lock.json',
  'packages',
  'plugins',
  'scripts',
  'tests',
  'tsconfig.json',
  'README.md',
  'PLUGIN.md',
  'Install.cmd',
  'Panel.cmd',
  'dist/install.mjs',
  'dist/NOTICES.txt',
  'dist/demo.mjs',
  'Demo.cmd',
  'Connect.cmd',
]
const name = `Codex-Remote-${lock.version}.zip`
const archive = 'dist/' + name
execFileSync('tar.exe', ['-a', '-cf', archive, ...paths])
writeFileSync(
  archive + '.sha256',
  createHash('sha256').update(readFileSync(archive)).digest('hex') + '  ' + name + '\n',
)
console.log('Created', archive)
