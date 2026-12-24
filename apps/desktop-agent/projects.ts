import { DatabaseSync } from 'node:sqlite'
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { windows, type Options } from '../../packages/codex-adapter/runtime.ts'
import { privatePath } from './store.ts'

export const codexHome = () => resolve(process.env.CODEX_HOME || join(homedir(), '.codex'))
export const pathKey = (path: string) => (windows ? path.toLowerCase() : path)
function inside(root: string, target: string) {
  const path = relative(root, target)
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}
function local(path: string) {
  return isAbsolute(path) && !/[\x00-\x1f]/.test(path) && (!windows || /^[a-z]:[\\/]/i.test(path))
}
function canonical(path: string) {
  return existsSync(path) ? realpathSync.native(path) : path
}
export function projectPath(path: string, home: string) {
  if (windows) path = path.replace(/^\\\\\?\\(?=[a-z]:\\)/i, '')
  if (!local(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory())
    throw Error('请选择有效的本机项目文件夹')
  const cwd = realpathSync.native(path)
  if (
    !local(cwd) ||
    cwd === parse(cwd).root ||
    inside(cwd, canonical(homedir())) ||
    [home, join(homedir(), '.codex'), dirname(privatePath(cwd, home))].some((p) => {
      const other = canonical(p)
      return inside(cwd, other) || inside(other, cwd)
    })
  )
    throw Error('请选择独立的项目文件夹，不能使用根目录、用户目录或配置目录')
  return cwd
}

// The project registry is authoritative even when empty. Older snapshots can
// contain projects the user has since removed. Never infer grants from thread cwd.
type ProjectRoot = { path: unknown; name?: unknown }
function registry(home: string): ProjectRoot[] | undefined {
  const file = readdirSync(home)
    .filter((f) => /^state_\d+\.sqlite$/.test(f))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0]
  if (!file) return
  const db = new DatabaseSync(join(home, file), { readOnly: true, timeout: 150 })
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_roots'").get()) return
    const hasName = db
      .prepare('PRAGMA table_info(projects)')
      .all()
      .some((column) => column.name === 'name')
    return db
      .prepare(
        'SELECT r.path,' +
          (hasName ? 'p.name' : 'NULL') +
          ' AS name FROM project_roots r JOIN projects p ON p.id=r.project_id ORDER BY p.position,r.position',
      )
      .all()
      .map(({ path, name }) => ({ path, name }))
  } finally {
    db.close()
  }
}
const legacyKeys = [
  'local-projects',
  'electron-saved-workspace-roots',
  'active-workspace-roots',
  'project-order',
]
function legacy(home: string): ProjectRoot[] {
  const file = join(home, '.codex-global-state.sqlite')
  const data: Record<string, unknown> = {}
  if (existsSync(file)) {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const get = db.prepare('SELECT value FROM settings WHERE key=?')
      for (const key of legacyKeys) {
        const row = get.get(key)
        if (typeof row?.value === 'string') data[key] = JSON.parse(row.value)
      }
    } finally {
      db.close()
    }
  }
  if (!Object.keys(data).length) {
    const json = join(home, '.codex-global-state.json')
    if (!existsSync(json)) return []
    Object.assign(data, JSON.parse(readFileSync(json, 'utf8')))
  }
  const projects = data['local-projects']
  if (projects && typeof projects === 'object')
    return Object.values(projects).flatMap((x) =>
      Array.isArray(x?.rootPaths) ? x.rootPaths.map((path: unknown) => ({ path, name: x.name })) : [],
    )
  for (const key of legacyKeys.slice(1)) {
    const arr = data[key]
    if (Array.isArray(arr)) return arr.map((path) => ({ path }))
  }
  return []
}
export function scanProjects(home = codexHome()) {
  const paths = new Map<string, string>()
  const names: Record<string, string> = {}
  let skipped = 0
  try {
    for (const { path: raw, name } of registry(home) ?? legacy(home)) {
      try {
        if (typeof raw !== 'string') throw Error()
        const path = projectPath(raw, home)
        // An automatic grant must never silently follow a redirected directory.
        if (relative(windows ? raw.replace(/^\\\\\?\\/, '') : raw, path) !== '') throw Error()
        const key = pathKey(path)
        if (paths.has(key)) continue
        paths.set(key, path)
        // The first project in desktop order owns the label for a duplicate root.
        // Labels are display-only and never participate in path selection.
        if (typeof name === 'string') {
          const label = name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
          if (label) names[path] = label
        }
      } catch {
        skipped++
      }
    }
    return { paths: [...paths.values()], names, skipped, failed: false }
  } catch {
    return { paths: [] as string[], names: {} as Record<string, string>, skipped: 0, failed: true }
  }
}
// Older versions kept only a hashed workspace path. Rank those profiles by
// active pairings, then last successful use. Never treat an audit entry as a grant.
function lastPath(home: string) {
  return join(privatePath('last-panel', home), 'workspace.json')
}
export function rememberProject(cwd: string, home: string) {
  const file = lastPath(home)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, JSON.stringify(cwd), { mode: 0o600 })
}
export function preferredProject(paths: string[], home = codexHome(), pairedOnly = false) {
  let recent = ''
  try {
    const path = JSON.parse(readFileSync(lastPath(home), 'utf8'))
    if (typeof path === 'string' && relative(path, projectPath(path, home)) === '') recent = path
  } catch {}
  const choices = [...new Set([recent, ...paths].filter(Boolean))]
  const profiles = choices.flatMap((cwd) => {
    const dir = privatePath(cwd, home)
    const file = join(dir, 'panel.json')
    const registry = join(dir, 'registry.sqlite')
    try {
      const edited = statSync(file).mtimeMs
      let paired = false,
        seen = 0
      if (existsSync(registry) && existsSync(join(dir, 'device.key'))) {
        const db = new DatabaseSync(registry, { readOnly: true, timeout: 250 })
        try {
          const row = db
            .prepare(
              'SELECT count(*) AS n,max(p.stamp) AS stamp FROM devices d LEFT JOIN presence p ON p.device=d.id',
            )
            .get()
          paired = Number(row?.n) > 0
          seen = Number(row?.stamp || 0)
        } finally {
          db.close()
        }
      }
      if (pairedOnly && !paired) return []
      return [{ cwd, paired, seen, edited }]
    } catch {
      return []
    }
  })
  profiles.sort(
    (a, b) =>
      Number(b.paired) - Number(a.paired) ||
      Number(b.cwd === recent) - Number(a.cwd === recent) ||
      b.seen - a.seen ||
      b.edited - a.edited,
  )
  return profiles[0]?.cwd ?? (pairedOnly ? undefined : paths[0])
}

export function extraProjects(primary: Options, manual: string[], detected: string[] = []) {
  const keys = new Set([pathKey(primary.cwd)])
  const extra: Options[] = []
  for (const path of manual) {
    const cwd = projectPath(path, primary.home)
    if (keys.has(pathKey(cwd))) throw Error('项目目录重复，请每个目录只填写一次')
    keys.add(pathKey(cwd))
    extra.push({ ...primary, cwd })
  }
  for (const cwd of detected) {
    if (keys.has(pathKey(cwd))) continue
    keys.add(pathKey(cwd))
    extra.push({ ...primary, cwd })
  }
  // Leave room for sync events, approvals and identifiers in one encrypted frame.
  if (2 * Buffer.byteLength(JSON.stringify([...keys])) + keys.size * 120 > 320000)
    throw Error('工作区列表过长，请减少共享目录')
  return extra
}
