// Static import from the user-supplied AI-HUB Android 0.5.183 (603) release.
// No app code is executed and no network settings or executable modules are imported.
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
const apk = process.argv[2] || '../ai-hub-android-cn.apk'
const sha = createHash('sha256').update(fs.readFileSync(apk)).digest('hex')
if (sha !== 'cf8d4ee06335ea65262e3f28d79d339c4b4a9c5ce4bed6d4c4bab13700a0e1d1')
  throw Error('Expected the original AI-HUB 0.5.183 (603) APK')
const bundle = execFileSync('tar', ['-xOf', apk, 'assets/index.android.bundle'], {
  maxBuffer: 48 * 1024 * 1024,
})
if (bundle.readUInt32LE(8) !== 99) throw Error('Unsupported UI string table')
const u32 = (i) => bundle.readUInt32LE(i)
const table = 128 + 12 * u32(40) + 4 * (u32(44) + u32(48))
const overflow = table + 4 * u32(52)
const start = overflow + 8 * u32(56)
function entry(id) {
  const record = u32(table + id * 4)
  let len = record >>> 24,
    off = (record >>> 1) & 0x7fffff
  if (len === 255) {
    len = u32(overflow + off * 8 + 4)
    off = u32(overflow + off * 8)
  }
  return bundle.toString(
    record & 1 ? 'utf16le' : 'latin1',
    start + off,
    start + off + len * (1 + (record & 1)),
  )
}

const select = (keys) => Object.fromEntries(Object.entries(keys).map(([key, id]) => [key, entry(id)]))
const palette = select({
  canvas: 76130,
  panel: 76148,
  input: 76151,
  border: 76160,
  text: 76240,
  secondary: 76231,
  placeholder: 76197,
  accent: 76184,
  primary: 76169,
  added: 76187,
  removed: 76213,
  addedBg: 76136,
  chip: 76143,
  warm: 76218,
})
const labels = select({
  sessions: 32583,
  devices: 33965,
  settings: 24417,
  newChat: 34676,
  search: 35748,
  chooseSpace: 37982,
  chooseDevice: 37993,
  pin: 34010,
  unpin: 34008,
  more: 32588,
  scan: 34151,
  send: 24683,
  sending: 33949,
  stop: 11509,
  refresh: 33708,
  latest: 34241,
  empty: 36030,
  placeholder: 87714,
  close: 65526,
  running: 24374,
})
if (
  Object.values(palette).some((x) => !/^#[0-9a-f]{6}$/i.test(x)) ||
  Object.values(labels).some((x) => x.length > 16 || !/[一-龥]/.test(x))
)
  throw Error('Unexpected UI resource')
const result = { palette, labels }
const file = 'apps/mobile/src/hub.json'
const text = JSON.stringify(result, null, 2) + '\n'
if (process.argv.includes('--check')) {
  if (fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n') !== text) throw Error('UI resource mismatch')
} else fs.writeFileSync(file, text)
console.log(
  'AI-HUB 603 • ' + Object.keys(palette).length + ' colors, ' + Object.keys(labels).length + ' labels',
)
