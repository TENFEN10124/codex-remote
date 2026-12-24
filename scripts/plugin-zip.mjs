import './plugin.mjs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
process.chdir(join(import.meta.dirname, '..'))
const manifest = JSON.parse(readFileSync('plugins/codex-remote/.codex-plugin/plugin.json', 'utf8'))
const name = 'Codex-Remote-Plugin-' + manifest.version + '.zip'
const path = join('dist', name)
execFileSync('tar.exe', [
  '-a',
  '-cf',
  path,
  '.agents/plugins/marketplace.json',
  'plugins/codex-remote',
  'Install.cmd',
  'Panel.cmd',
  'dist/install.mjs',
  'PLUGIN.md',
  'THIRD_PARTY.md',
])
writeFileSync(
  path + '.sha256',
  createHash('sha256').update(readFileSync(path)).digest('hex') + '  ' + name + '\n',
)
console.log('Created', path)
