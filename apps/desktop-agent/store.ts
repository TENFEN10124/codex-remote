import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, createHash } from 'node:crypto'
import { powershell, windows } from '../../packages/codex-adapter/runtime.ts'
import type { Role } from '../../packages/protocol/index.ts'

export function privatePath(cwd: string, home: string) {
  return join(
    windows ? process.env.LOCALAPPDATA || homedir() : homedir(),
    '.codex-remote',
    createHash('sha256')
      .update(JSON.stringify([cwd, home]))
      .digest('hex')
      .slice(0, 24),
  )
}

export function privateDir(cwd: string, home: string) {
  const path = privatePath(cwd, home)
  mkdirSync(path, { recursive: true, mode: 0o700 })
  return path
}
function protect(input: string, operation: 'Protect' | 'Unprotect') {
  if (!windows) return input
  const res = powershell(
    "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::" +
      operation +
      '($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))',
    input,
  )
  if (res.status !== 0 || !res.stdout?.trim()) throw Error('Windows DPAPI 无法读取或保护设备身份')
  return res.stdout.trim()
}
export function getSeed(path: string) {
  const file = join(path, 'device.key')
  if (!existsSync(file))
    writeFileSync(file, protect(randomBytes(32).toString('base64'), 'Protect'), { mode: 0o600, flag: 'wx' })
  const seed = Buffer.from(protect(readFileSync(file, 'utf8'), 'Unprotect'), 'base64')
  if (seed.length !== 32) throw Error('本机身份不可用')
  return seed
}
export class Store {
  db: DatabaseSync
  constructor(file = ':memory:') {
    this.db = new DatabaseSync(file)
    this.db.exec(
      'PRAGMA busy_timeout=2500; PRAGMA synchronous=FULL;' +
        'CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,role TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS receipts(device TEXT,mid TEXT,action TEXT,result TEXT,stamp INTEGER,PRIMARY KEY(device,mid));' +
        'CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY);' +
        'CREATE TABLE IF NOT EXISTS presence(device TEXT PRIMARY KEY,stamp INTEGER,mode TEXT);' +
        'CREATE TABLE IF NOT EXISTS audit(stamp INTEGER,device TEXT,action TEXT);',
    )
  }
  audit(id: string, event: string) {
    this.db.prepare('INSERT INTO audit VALUES (?,?,?)').run(Date.now(), id, event)
  }
  devices() {
    return this.db.prepare('SELECT id,role FROM devices').all() as { id: string; role: Role }[]
  }
  seen(id: string, mode: 'lan' | 'tunnel') {
    this.db
      .prepare('INSERT OR REPLACE INTO presence(device,stamp,mode) VALUES (?,?,?)')
      .run(id, Date.now(), mode)
  }
  records() {
    return this.db
      .prepare(
        `SELECT d.id,d.role,p.stamp,p.mode FROM devices d LEFT JOIN presence p ON p.device=d.id
       ORDER BY p.stamp DESC`,
      )
      .all() as { id: string; role: Role; stamp: number | null; mode: string | null }[]
  }
  removed() {
    return this.db
      .prepare(
        `SELECT device as id,max(stamp) as stamp FROM audit WHERE action='revoke'
      AND NOT EXISTS (SELECT 1 FROM devices WHERE id=audit.device) GROUP BY device ORDER BY stamp DESC`,
      )
      .all() as { id: string; stamp: number }[]
  }
  role(id: string) {
    return this.db.prepare('SELECT role FROM devices WHERE id=?').get(id)?.role as Role | undefined
  }
  allow(id: string, role: Role) {
    this.db.prepare('INSERT OR REPLACE INTO devices(id,role) VALUES (?,?)').run(id, role)
    this.audit(id, 'allow.' + role)
  }
  revoke(id: string) {
    this.db.prepare('DELETE FROM devices WHERE id=?').run(id)
    this.audit(id, 'revoke')
  }
  remember(thread: string) {
    this.db.prepare('INSERT OR IGNORE INTO threads VALUES (?)').run(thread)
  }
  owns(thread: string) {
    return !!this.db.prepare('SELECT 1 FROM threads WHERE id=?').get(thread)
  }
  receipt(device: string, mid: string) {
    const row = this.db
      .prepare('SELECT result,action FROM receipts WHERE device=? AND mid=?')
      .get(device, mid)
    return row ? { type: row.action, result: row.result ? JSON.parse(String(row.result)) : null } : null
  }
  reserve(device: string, mid: string, type: string) {
    return (
      this.db
        .prepare('INSERT OR IGNORE INTO receipts VALUES (?,?,?,NULL,?)')
        .run(device, mid, type, Date.now()).changes === 1
    )
  }
  finish(device: string, mid: string, result: object) {
    this.db
      .prepare('UPDATE receipts SET result=? WHERE device=? AND mid=?')
      .run(JSON.stringify(result), device, mid)
  }
  close() {
    this.db.close()
  }
}
