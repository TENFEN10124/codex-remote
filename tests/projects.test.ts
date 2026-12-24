import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync, realpathSync } from 'node:fs'
import { join, parse } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { extraProjects, preferredProject, scanProjects } from '../apps/desktop-agent/projects.ts'
import { privatePath } from '../apps/desktop-agent/store.ts'

function fixture(t: TestContext) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'remote-discover-')))
  const handles: DatabaseSync[] = []
  const database = (file: string) => {
    const db = new DatabaseSync(file)
    handles.push(db)
    return db
  }
  t.after(() => {
    for (const db of handles) db.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 4 })
  })
  const [home, a, b] = ['codex', '项目 A', '项目 B'].map((name) => {
    const p = join(root, name)
    mkdirSync(p)
    return p
  })
  return { root, home, a, b, database }
}
test('优先读取新项目库，包含无会话和多根项目，排除旧记录、重定向与配置目录', (t) => {
  const { root, home, a, b, database } = fixture(t)
  const link = join(root, 'alias')
  symlinkSync(a, link, 'junction')
  writeFileSync(
    join(home, '.codex-global-state.json'),
    JSON.stringify({ 'local-projects': { stale: { rootPaths: [b] } } }),
  )
  const db = database(join(home, 'state_5.sqlite'))
  db.exec(
    "CREATE TABLE projects(id TEXT,position INTEGER,name TEXT); CREATE TABLE project_roots(project_id TEXT,position INTEGER,path TEXT); INSERT INTO projects VALUES('p',0,'我的自定义名称')",
  )
  const insert = db.prepare("INSERT INTO project_roots VALUES('p',?,?)")
  assert.deepEqual(scanProjects(home).paths, [])
  const values = [a, a + '/', link, home, homedir(), parse(a).root, root, 'relative', join(root, 'missing')]
  if (process.platform === 'win32') values.push(a.toLowerCase(), '\\\\?\\' + a, '\\\\example\\share')
  values.forEach((x, i) => insert.run(i, x))
  assert.deepEqual(scanProjects(home).paths, [a])
  assert.equal(scanProjects(home).names[a], '我的自定义名称')
  insert.run(100, b)
  assert.deepEqual(scanProjects(home).paths, [a, b])
  assert.equal(scanProjects(home).names[b], '我的自定义名称')
  assert.equal(preferredProject([a, b], home), a)
  assert(!existsSync(privatePath(a, home)))
  db.exec('DELETE FROM projects')
  assert.deepEqual(scanProjects(home).paths, [])
})
test('旧版 JSON 与 SQLite 兼容，识别超过 15 个项目并合并固定共享', (t) => {
  const { root, home, a, b, database } = fixture(t)
  writeFileSync(
    join(home, '.codex-global-state.json'),
    JSON.stringify({ 'electron-saved-workspace-roots': [b, a] }),
  )
  assert.deepEqual(scanProjects(home).paths, [b, a])
  const db = database(join(home, '.codex-global-state.sqlite'))
  db.exec('CREATE TABLE settings(key TEXT, value TEXT)')
  const roots = [
    a,
    b,
    ...Array.from({ length: 20 }, (_, i) => {
      const p = join(root, 'item' + i)
      mkdirSync(p)
      return p
    }),
  ]
  db.prepare("INSERT INTO settings VALUES('local-projects',?)").run(
    JSON.stringify({ a: { name: 'legacy name', rootPaths: roots } }),
  )
  const paths = scanProjects(home).paths
  assert.deepEqual(paths, roots)
  assert.equal(scanProjects(home).names[a], 'legacy name')
  assert.deepEqual(
    extraProjects({ home, cwd: a, version: 'test', bin: 'test' }, [b], paths).map((p) => p.cwd),
    roots.slice(1),
  )
  writeFileSync(join(home, 'state_5.sqlite'), 'corrupt')
  assert.equal(scanProjects(home).failed, true)
  assert.deepEqual(scanProjects(home).paths, [])
})

test('新版项目库优先使用桌面名称，空名称回退，重复根目录按桌面顺序选择', (t) => {
  const { home, a, b, database } = fixture(t)
  writeFileSync(
    join(home, '.codex-global-state.json'),
    JSON.stringify({ 'local-projects': { old: { name: '旧名称', rootPaths: [a] } } }),
  )
  assert.equal(scanProjects(home).names[a], '旧名称')
  const db = database(join(home, 'state_7.sqlite'))
  db.exec(
    "CREATE TABLE projects(id TEXT,position INTEGER,name TEXT); CREATE TABLE project_roots(project_id TEXT,position INTEGER,path TEXT); INSERT INTO projects VALUES('p',0,'  设计 🎨  '),('q',1,'   ')",
  )
  db.prepare("INSERT INTO project_roots VALUES('q',0,?),('p',0,?),('q',1,?)").run(a, a, b)
  assert.deepEqual(scanProjects(home).names, { [a]: '设计 🎨' })
  db.exec('UPDATE projects SET name=NULL')
  assert.deepEqual(scanProjects(home).names, {})
})
