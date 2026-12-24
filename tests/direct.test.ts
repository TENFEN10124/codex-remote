import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, linkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { channel, encode, fingerprint, identity, prove } from '../packages/crypto/index.ts'
import { DirectClientTransport } from '../packages/protocol/transport.ts'
import { RemoteClient } from '../packages/protocol/client.ts'
import { checkEndpoint, tunnelEndpoint, invitation } from '../packages/protocol/index.ts'
import { download } from '../packages/protocol/file.ts'
import { DirectAgentTransport, sameNetwork } from '../packages/protocol/direct.ts'
import { Agent } from '../apps/desktop-agent/agent.ts'
import { Store, getSeed } from '../apps/desktop-agent/store.ts'
import { exportFile } from '../apps/desktop-agent/workspace.ts'
import type { Rpc, Json } from '../packages/codex-adapter/runtime.ts'

const key = () => randomBytes(32)
async function wait(f: () => unknown) {
  for (let i = 0; i < 180; i++) {
    if (f()) return
    await pause(40)
  }
  throw Error('等待超时 ' + String(f))
}
test('公钥与目标绑定、双向密文、拒绝篡改和重放', () => {
  const a = key(),
    b = key()
  const m = prove(key(), a, encode(key()), null)
  const n = prove(key(), b, encode(key()), m.id)
  const tx = channel(a, m, n),
    rx = channel(b, n, m)
  const f = tx.seal({ text: '保密' })
  assert(!JSON.stringify(f).includes('保密'))
  assert.throws(() => rx.open({ ...f, time: f.time + 1 }))
  assert.equal(rx.open(f).text, '保密')
  assert.throws(() => rx.open(f))
  assert.throws(() => channel(a, m, { ...n, id: identity(key()) }))
})
test('落盘去重和身份保护，重启后仍生效', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'remote-store-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  assert.deepEqual(getSeed(dir), getSeed(dir))
  const path = join(dir, 'test.db')
  const s = new Store(path)
  assert(s.reserve('phone', 'id', 'turn'))
  s.close()
  const again = new Store(path)
  assert(!again.reserve('phone', 'id', 'turn'))
  again.close()
})
test('文件分块与跨设备隔离，单次下载、内容校验及目录限制', async (t) => {
  const link = new DirectAgentTransport({ host: '127.0.0.1', port: 0, seed: key() })
  const save = (data: string[]) => link.putChunks('phone', data)
  const read = async (id: string) => link.takeChunk('phone', id)
  const dir = mkdtempSync(join(tmpdir(), 'remote-file-'))
  t.after(async () => {
    await link.close()
    rmSync(dir, { force: true, recursive: true })
  })
  mkdirSync(join(dir, 'exports'))
  const data = randomBytes(151111)
  const path = join(dir, 'exports', 'demo.bin')
  writeFileSync(path, data)
  const handle = await exportFile(dir, 'demo.bin', save)
  assert.throws(() => link.takeChunk('other', handle.handles[0]))
  assert.deepEqual(Buffer.from((await download(read, handle)).bytes), data)
  await assert.rejects(download(read, handle))
  linkSync(path, join(dir, 'linked.bin'))
  for (const name of ['../demo', 'C:/file', 'a/.env', 'private.pem', 'demo.bin', 'file:alt'])
    await assert.rejects(exportFile(dir, name, save))
})
test('设备配对、鉴权、任务回执、断线补发、拒绝远程审批、撤销与监听重启', async (t) => {
  const link = new DirectAgentTransport({ host: '127.0.0.1', port: 0, seed: key() })
  await link.listen()
  const setup = {
    mode: link.mode,
    endpoint: link.endpoint,
    random: randomBytes,
    createSocket: (url: string) => new WebSocket(url),
  }
  const store = new Store()
  const opts = { cwd: process.cwd(), home: '', bin: '', version: '' }
  const agent = new Agent(opts, link, store)
  agent.onCandidate = () => {}
  const rpc = new EventEmitter() as Rpc
  rpc.mode = 'standalone'
  let starts = 0
  const responses: Json[] = []
  rpc.send = (m) => responses.push(m)
  rpc.call = async (method, p) => {
    if (method === 'thread/start')
      return {
        thread: { id: 'new', cwd: opts.cwd },
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandbox: { type: 'readOnly' },
      }
    if (method === 'thread/read') return { thread: { id: p!.threadId, cwd: join(opts.cwd, 'other') } }
    if (method === 'turn/start') {
      starts++
      rpc.emit('notification', { method: 'turn/started', params: { threadId: 'new', turn: { id: 't' } } })
      return { turn: { id: 't' } }
    }
    throw Error(method)
  }
  agent.attach(rpc)
  const info = agent.pair(),
    seed = key(),
    id = identity(seed)
  const phone = new DirectClientTransport({ ...setup, target: info.agent, seed })
  const client = new RemoteClient(phone, info.token)
  const events: any[] = []
  let sync = 0
  client.onSync = () => {
    sync++
  }
  client.onEvent = (e) => events.push(e)
  t.after(async () => {
    phone.disconnect()
    rpc.emit('offline')
    store.close()
    await link.close()
  })
  phone.connect()
  await wait(() => agent.candidate === id)
  assert(!agent.authorize('wrong', 'operator'))
  assert(agent.authorize(fingerprint(id), 'viewer'))
  assert(!agent.authorize(fingerprint(id), 'operator'))
  await wait(() => sync > 0)
  await assert.rejects(client.call({ type: 'codex.thread.start', payload: {} }), /权限/)
  store.allow(id, 'operator')
  await assert.rejects(client.call({ type: 'codex.thread.resume', payload: { threadId: 'foreign' } }), /范围/)
  assert.equal((await client.call({ type: 'codex.thread.start', payload: {} })).thread.id, 'new')
  const turn = { type: 'codex.turn.start' as const, payload: { text: '测试', threadId: 'new' } }
  const mid = client.nextId()
  await client.call(turn, mid)
  await client.call(turn, mid)
  assert.equal(starts, 1)
  phone.disconnect()
  await wait(() => !agent.online.size)
  agent.publish('codex.item.delta', { text: 'missing' })
  phone.connect()
  await wait(() => events.find((e) => e.payload.text === 'missing'))
  assert.equal(events.filter((e) => e.payload.text === 'missing').length, 1)
  const ref = { threadId: 'new', turnId: 't', itemId: 'i' }
  rpc.emit('request', {
    method: 'item/commandExecution/requestApproval',
    id: 12,
    params: { ...ref, command: 'npm test', availableDecisions: ['accept', 'decline'] },
  })
  assert.deepEqual(responses, [{ id: 12, result: { decision: 'decline' } }])
  link.opts.port = link.port
  await link.close()
  await wait(() => !agent.online.size)
  await link.listen()
  await wait(() => agent.online.size === 1)
  await client.call(turn, mid)
  assert.equal(starts, 1)
  assert(agent.revoke(fingerprint(id)))
  await wait(() => !agent.online.size)
  assert(!store.role(id))
  phone.connect()
  await wait(() => phone.getStatus() === 'online')
  await assert.rejects(client.call(turn), /撤销/)
})
test('只允许同网段私有 IPv4 和指定的 TLS 隧道，拒绝旧版邀请码', () => {
  const mask = '255.255.255.0'
  assert(sameNetwork('192.168.1.42', '192.168.1.1', mask))
  for (const ip of ['192.168.2.42', '8.8.8.8', '127.0.0.1', '::1'])
    assert(!sameNetwork(ip, '192.168.1.1', mask))
  checkEndpoint('lan', 'ws://172.31.255.254:8787/ws')
  for (const host of [
    '172.32.0.1',
    '192.168.001.2',
    '0.0.0.0',
    '10.0.0.256',
    'host.local',
    '8.8.8.8',
    'user@10.0.0.1',
  ])
    assert.throws(() => checkEndpoint('lan', 'ws://' + host + ':8787/ws'))
  for (const input of [
    'ws://test.example/ws',
    'https://user@a.example',
    'wss://192.168.1.1/ws',
    'https://a.local',
    'https://a.example:65536',
    'https://a.example/?id=1',
    'https://a.example/ws#hi',
    'https://a.example/../ws',
    'https://a.example/%2e',
    'https://localhost',
    'https://test.example//ws',
  ])
    assert.throws(() => tunnelEndpoint(input), input)
  assert.equal(tunnelEndpoint('HTTPS://Own.Example:443/'), 'wss://own.example/ws')
  const tunnels = ['https://one.example', 'wss://two.example:8443/Team-A/codex'].map(tunnelEndpoint)
  const info = { host: '127.0.0.1', port: 0, seed: key(), tunnels }
  assert.throws(() => new DirectAgentTransport({ ...info, host: '10.0.0.1' }))
  const store = new Store()
  const agent = new Agent(
    { cwd: process.cwd(), home: '', bin: '', version: '' },
    new DirectAgentTransport(info),
    store,
  )
  const first = agent.pair(),
    second = agent.pair(tunnels[1])
  assert.equal(first.endpoint, 'wss://one.example/ws')
  assert.equal(second.endpoint, 'wss://two.example:8443/Team-A/codex')
  assert.equal(first.agent, second.agent)
  assert.notEqual(first.token, second.token)
  invitation.parse(second)
  assert.throws(() => agent.pair('wss://third.example/ws'))
  for (const extra of [
    { v: 1 },
    { relay: second.endpoint },
    { mode: 'lan' },
    { endpoint: 'ws://127.0.0.1:8787/ws' },
  ])
    assert(!invitation.safeParse({ ...second, ...extra }).success)
  store.close()
})
test('电脑身份错误时停止连接', async (t) => {
  const link = new DirectAgentTransport({ host: '127.0.0.1', port: 0, seed: key() })
  await link.listen()
  const phone = new DirectClientTransport({
    mode: link.mode,
    endpoint: link.endpoint,
    seed: key(),
    target: identity(key()),
    random: randomBytes,
    createSocket: (url) => new WebSocket(url),
  })
  t.after(async () => {
    phone.disconnect()
    await link.close()
  })
  phone.connect()
  await wait(() => phone.getStatus() === 'invalid')
})
test('已授权手机使用同一个加密连接下载文件，撤销后不能继续读取', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'direct-download-'))
  const link = new DirectAgentTransport({ host: '127.0.0.1', port: 0, seed: key() })
  await link.listen()
  const store = new Store()
  const agent = new Agent({ cwd: dir, home: '', bin: '', version: '' }, link, store, { files: true })
  const seed = key(),
    id = identity(seed)
  const phone = new DirectClientTransport({
    mode: link.mode,
    endpoint: link.endpoint,
    seed,
    target: identity(link.opts.seed),
    random: randomBytes,
    createSocket: (url) => new WebSocket(url),
  })
  const client = new RemoteClient(phone)
  t.after(async () => {
    phone.disconnect()
    await link.close()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  mkdirSync(join(dir, 'exports'))
  const data = randomBytes(150000)
  writeFileSync(join(dir, 'exports', 'result.bin'), data)
  store.allow(id, 'viewer')
  phone.connect()
  await wait(() => agent.online.has(id))
  const get = () => client.call({ type: 'workspace.file.get', payload: { path: 'result.bin' } })
  await assert.rejects(get(), /下载/)
  store.allow(id, 'operator')
  const read = async (handle: string) =>
    (await client.call({ type: 'workspace.file.chunk', payload: { handle } })).data
  const file = await get()
  assert.deepEqual(Buffer.from((await download(read, file)).bytes), data)
  await assert.rejects(read(file.handles[0]))
  const pending = await get()
  assert(agent.revoke(fingerprint(id)))
  assert.throws(() => link.takeChunk(id, pending.handles[0]))
})

test('会话附件绑定工作区和会话，限制角色与大小，加密传输图片和交付文件', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'chat-attachments-'))
  const extra = join(root, 'extra')
  mkdirSync(extra)
  const link = new DirectAgentTransport({ host: '127.0.0.1', port: 0, seed: key() })
  await link.listen()
  const store = new Store()
  const opts = { cwd: root, home: '', bin: '', version: '' }
  const agent = new Agent(opts, link, store, { attachments: true }, [{ ...opts, cwd: extra }])
  const rpc = new EventEmitter() as Rpc
  const image = Buffer.from('89504e470d0a1a0a', 'hex')
  const notes = '本机演示说明'
  writeFileSync(join(root, 'report file.md'), notes)
  writeFileSync(join(root, 'large.pdf'), Buffer.alloc(4194305))
  writeFileSync(join(root, 'secret.txt'), 'private')
  writeFileSync(join(root, 'photo.png'), image)
  const answer = {
    type: 'agentMessage',
    phase: 'final_answer',
    id: 'reply',
    text: '[说明](<report file.md>) [太大](large.pdf) [隐私](secret.txt) [越界](../other.pdf) [类型](x.exe) ![图](photo.png)',
  }
  for (const id of ['t', 'u']) store.remember(id)
  rpc.call = async (method, p) => {
    if (method === 'thread/read') return { thread: { id: p!.threadId, cwd: root } }
    if (method === 'thread/turns/list')
      return {
        data: [
          {
            id: 'turn',
            status: 'completed',
            items: [
              {
                id: 'prompt',
                type: 'userMessage',
                content: [{ type: 'text', text: '[用户输入](user.pdf)' }],
              },
              { id: 'gen', type: 'imageGeneration', status: 'completed', result: image.toString('base64') },
              answer,
            ],
          },
        ],
      }
    throw Error(method)
  }
  agent.attach(rpc)
  const seed = key(),
    id = identity(seed)
  const phone = new DirectClientTransport({
    mode: link.mode,
    endpoint: link.endpoint,
    seed,
    target: identity(link.opts.seed),
    random: randomBytes,
    createSocket: (url) => new WebSocket(url),
  })
  const client = new RemoteClient(phone)
  t.after(async () => {
    phone.disconnect()
    rpc.emit('offline')
    await link.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  store.allow(id, 'viewer')
  phone.connect()
  await wait(() => agent.online.has(id))
  const read = async () => client.call({ type: 'codex.thread.read', payload: { threadId: 't' } })
  const page = await read()
  assert(!page.items[0].attachments)
  const [note, big, blocked, exe, photo] = page.items[2].attachments
  assert.deepEqual((await read()).items[2].attachments, page.items[2].attachments)
  assert.equal(exe, null)
  assert.equal(page.items[2].attachments.length, 5)
  const get = (handle: string, threadId = 't') =>
    client.call({ type: 'workspace.attachment.get', payload: { threadId, handle } })
  const chunk = async (handle: string) =>
    (await client.call({ type: 'workspace.file.chunk', payload: { handle } })).data
  await assert.rejects(get(note), /未开放/)
  store.allow(id, 'operator')
  await assert.rejects(get(note, 'u'), /附件/)
  await assert.rejects(get(big), /4 MiB/)
  await assert.rejects(get(blocked), /附件/)
  await assert.rejects(
    client.call({ type: 'workspace.file.get', payload: { path: 'report file.md' } }),
    /下载/,
  )
  const pending = await get(note)
  client.workspaceId = [...agent.projects.keys()][1]
  await assert.rejects(get(note), /范围/)
  await assert.rejects(chunk(pending.handles[0]))
  client.workspaceId = undefined
  assert.equal(Buffer.from((await download(chunk, pending)).bytes).toString(), notes)
  for (const handle of [photo, page.items[1].attachments[0]])
    assert.deepEqual(Buffer.from((await download(chunk, await get(handle))).bytes), image)
  let received: Json | undefined
  client.onEvent = (e) => {
    received = e.payload.item
  }
  agent.sessions!.attached.add('t')
  rpc.emit('notification', {
    method: 'item/completed',
    params: { threadId: 't', turnId: 'turn', item: answer },
  })
  await wait(() => received?.attachments?.length)
  assert.equal((await get(received!.attachments[0])).name, 'report file.md')
  agent.flags.attachments = false
  await assert.rejects(get(note), /未开放/)
})
