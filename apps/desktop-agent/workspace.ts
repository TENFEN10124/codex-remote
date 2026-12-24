import { join, basename, relative, resolve, sep, isAbsolute } from 'node:path'
import { lstat, realpath, open } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { fileCipher, digest, encode } from '../../packages/crypto/index.ts'

import { imageMime, localPath, parseMessage, picture, transferable } from '../../packages/protocol/rich.ts'
import type { Json } from '../../packages/codex-adapter/runtime.ts'

export async function exportFile(cwd: string, name: string, store: (chunks: string[]) => string[]) {
  return readFileParts(cwd, ['exports', ...name.split('/')], store)
}
async function readFileParts(cwd: string, segments: string[], store: (chunks: string[]) => string[]) {
  if (
    segments.some(
      (s) =>
        !s ||
        s.startsWith('.') ||
        /[\\:\x00-\x1f<>|?*~]|[. ]$|credential|secret|password|id_rsa|id_ed25519|\.(key|pfx|pem|p12|kdbx|env|jks|sqlite|db)$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(
          s,
        ),
    )
  )
    throw Error('文件未开放')
  let path = cwd
  for (const s of segments) {
    path = join(path, s)
    if ((await lstat(path)).isSymbolicLink() || relative(path, await realpath(path)) !== '')
      throw Error('禁止链接')
  }
  const f = await open(path, 'r')
  let bytes: Buffer
  try {
    const stat = await f.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024)
      throw Error('需要 4 MiB 以内的普通文件')
    bytes = Buffer.alloc(stat.size)
    if ((await f.read(bytes)).bytesRead !== stat.size) throw Error('读取失败')
  } finally {
    await f.close()
  }
  return packFile(basename(path), bytes, store)
}
function packFile(name: string, bytes: Buffer, store: (chunks: string[]) => string[]) {
  const secret = randomBytes(32),
    chunks: string[] = []
  const count = Math.max(1, Math.ceil(bytes.length / 65536))
  for (let i = 0; i < count; i++) {
    const chunk = fileCipher(secret, i, count).encrypt(bytes.subarray(i * 65536, (i + 1) * 65536))
    chunks.push(encode(chunk))
  }
  return {
    name,
    handles: store(chunks),
    digest: digest(bytes),
    secret: encode(secret),
    size: bytes.length,
  }
}

type Entry = { workspace: string; thread: string; segments?: string[]; bytes?: Buffer; name: string }
export class Attachments {
  private entries = new Map<string, Entry>()
  private total = 0
  private add(entry: Entry) {
    // Repeated history refreshes must not evict still-visible attachments.
    for (const [key, old] of this.entries) {
      if (
        old.workspace === entry.workspace &&
        old.thread === entry.thread &&
        old.name === entry.name &&
        (entry.bytes ? old.bytes?.equals(entry.bytes) : old.segments?.join('/') === entry.segments?.join('/'))
      ) {
        this.entries.delete(key)
        this.entries.set(key, old)
        return key
      }
    }
    const key = encode(randomBytes(32))
    this.entries.set(key, entry)
    this.total += entry.bytes?.length ?? 0
    while (this.entries.size > 256 || this.total > 12 * 1024 * 1024) {
      const first = this.entries.keys().next().value!
      this.total -= this.entries.get(first)?.bytes?.length ?? 0
      this.entries.delete(first)
    }
    return key
  }
  register(workspace: string, cwd: string, thread: string, row: Json, raw: Json) {
    if (row.kind === 'imageGeneration' && typeof raw.result === 'string' && raw.result.length <= 5600000) {
      const bytes = Buffer.from(raw.result.replace(/^data:image\/[\w+.-]+;base64,/, ''), 'base64')
      const mime = imageMime(bytes)
      if (mime && bytes.length <= 4194304) {
        row.text =
          'Codex-' +
          String(raw.id)
            .replace(/[^a-zA-Z0-9_-]/g, '')
            .slice(0, 20) +
          '.' +
          mime.split('/')[1]
        row.attachments = [this.add({ workspace, thread, name: row.text, bytes })]
        return
      }
    }
    const paths =
      row.kind === 'agentMessage' && row.phase !== 'commentary' && !row.clipped
        ? parseMessage(row.text).files.map((f) => f.href)
        : row.kind === 'imageGeneration'
          ? [raw.savedPath]
          : row.kind === 'imageView'
            ? [raw.path]
            : []
    if (!paths.length) return
    row.attachments = paths.map((href) => {
      if (typeof href !== 'string') return null
      const path = localPath(href)
      if (!path || !(row.kind === 'agentMessage' ? transferable : picture).test(path)) return null
      const rel = relative(cwd, resolve(cwd, path))
      if (!rel || isAbsolute(rel) || rel.split(sep).some((part) => part.startsWith('.'))) return null
      return this.add({ workspace, thread, segments: rel.split(sep), name: basename(rel) })
    })
  }
  async get(
    workspace: string,
    cwd: string,
    thread: string,
    handle: string,
    store: (chunks: string[]) => string[],
  ) {
    const entry = this.entries.get(handle)
    if (!entry || entry.workspace !== workspace || entry.thread !== thread) throw Error('附件已失效')
    if (entry.bytes) return packFile(entry.name, entry.bytes, store)
    return readFileParts(cwd, entry.segments!, store)
  }
}
