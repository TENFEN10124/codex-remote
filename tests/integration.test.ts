import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fixture } from '../scripts/fixture.ts'
import { DirectAgentTransport } from '../packages/protocol/direct.ts'
import { RemoteClient, ThreadInUseError } from '../packages/protocol/client.ts'
import { DirectClientTransport } from '../packages/protocol/transport.ts'
import { connect, type Json, type Rpc } from '../packages/codex-adapter/runtime.ts'
import { Sessions, CliAdapter } from '../packages/codex-adapter/sessions.ts'
import { Store } from '../apps/desktop-agent/store.ts'
import { extraProjects, scanProjects } from '../apps/desktop-agent/projects.ts'
import { Agent } from '../apps/desktop-agent/agent.ts'
import { identity, fingerprint } from '../packages/crypto/index.ts'

async function until(f: () => unknown, timeout = 12000) {
  const end = Date.now() + timeout
  while (!f()) {
    if (Date.now() > end) throw Error('超时 ' + f.toString())
    await pause(25)
  }
}
test(
  '手机协议 → Agent → 真实 Codex，在同一范围内恢复、分支、任务回执和历史',
  { skip: process.env.SKIP_CODEX === '1', timeout: 60000 },
  async (t) => {
    const env = await fixture()
    const agentLink = new DirectAgentTransport({ host: '127.0.0.1', port: 0, seed: randomBytes(32) })
    await agentLink.listen()
    const db = new Store()
    const common = {
      mode: agentLink.mode,
      endpoint: agentLink.endpoint,
      random: randomBytes,
      createSocket: (url: string) => new WebSocket(url),
    }
    const extra = { ...env.opts, cwd: join(env.opts.cwd, '第二个项目') }
    mkdirSync(extra.cwd)
    writeFileSync(
      join(env.opts.home, '.codex-global-state.json'),
      JSON.stringify({ 'local-projects': { test: { rootPaths: [env.opts.cwd, extra.cwd] } } }),
    )
    const detected = scanProjects(env.opts.home)
    assert.deepEqual(detected.paths, [env.opts.cwd, extra.cwd])
    const agent = new Agent(env.opts, agentLink, db, {}, extraProjects(env.opts, [], detected.paths))
    const invitation = agent.pair()
    const mobileLink = new DirectClientTransport({
      ...common,
      seed: randomBytes(32),
      target: invitation.agent,
    })
    const client = new RemoteClient(mobileLink, invitation.token)
    const events: Json[] = []
    let workspace = ''
    let ready = false
    client.onSync = (msg) => {
      workspace = msg.workspaces[1].id
      ready = msg.mode === 'standalone'
    }
    client.onEvent = (e) => events.push(e)
    client.onError = (msg) => console.log('同步', msg)
    agent.onCandidate = (id) => {
      assert.equal(id, identity(mobileLink.opts.seed))
      assert(agent.authorize(fingerprint(id), 'operator'))
    }
    t.after(async () => {
      mobileLink.disconnect()
      agent.sessions?.rpc.close()
      db.close()
      await agentLink.close()
      await env.close()
    })
    agent.attach(await connect(env.opts, 'standalone'))
    mobileLink.connect()
    await until(() => ready)
    assert.match(workspace, /^[a-f0-9]{24}$/)
    client.workspaceId = 'f'.repeat(24)
    await assert.rejects(client.call({ type: 'codex.thread.start', payload: {} }), /工作区未授权/)
    client.workspaceId = undefined
    const { thread } = await client.call({ type: 'codex.thread.start', payload: {} })
    const threadId = thread.id
    const { models } = await client.call({ type: 'codex.model.list', payload: {} })
    const choice = models.find((m: Json) => m.efforts.includes('high') && m.model !== 'gpt-5.4')
    assert(choice)
    await assert.rejects(
      client.call({
        type: 'codex.turn.start',
        payload: { threadId, text: '测试', model: choice.model, effort: 'unknown' },
      }),
      /思考强度/,
    )
    assert.equal(env.control.calls, 0)
    const message = {
      type: 'codex.turn.start' as const,
      payload: { threadId, text: '工作区演示', model: choice.model, effort: 'high' },
    }
    const key = client.nextId()
    const { turnId } = await client.call(message, key)
    await until(() => events.some((e) => e.type === 'codex.turn.completed'))
    assert.equal(
      events
        .filter((e) => e.type === 'codex.item.delta')
        .map((e) => e.payload.text)
        .join(''),
      'local-ok',
    )
    assert.equal((await client.call(message, key)).turnId, turnId)
    assert.equal(env.control.calls, 1)
    assert.deepEqual(env.control.selections, [{ model: choice.model, effort: 'high' }])
    assert.equal(
      (await client.call({ type: 'system.receipt', payload: { key } })).receipt.result.result.turnId,
      turnId,
    )
    const { threads } = await client.call({ type: 'codex.thread.list', payload: {} })
    assert(threads.some((t: Json) => t.id === threadId))
    const { items } = await client.call({ type: 'codex.thread.read', payload: { threadId } })
    assert(items.some((i: Json) => i.text === 'local-ok'))
    client.workspaceId = workspace
    await assert.rejects(client.call({ type: 'codex.thread.read', payload: { threadId } }), /范围/)
    await assert.rejects(client.call(message), /范围/)
    const other = (await client.call({ type: 'codex.thread.start', payload: {} })).thread.id
    const sendOther = { type: 'codex.turn.start' as const, payload: { threadId: other, text: '另一目录' } }
    await client.call(sendOther)
    await until(() =>
      events.some(
        (e) =>
          e.type === 'codex.turn.completed' &&
          e.payload.threadId === other &&
          e.payload.workspaceId === workspace,
      ),
    )
    const list = async () =>
      (await client.call({ type: 'codex.thread.list', payload: {} })).threads.map((t: Json) => t.id)
    assert.deepEqual(await list(), [other])
    client.workspaceId = undefined
    assert.deepEqual(await list(), [threadId])
    await assert.rejects(client.call(sendOther), /范围/)
    const exit = agent.sessions!.rpc
    exit.child.kill()
    await until(() => exit.closed)
    await until(() => events.some((e) => e.type === 'system.offline'))
    agent.attach(await connect(env.opts, 'standalone'))
    client.workspaceId = workspace
    const resumed = await client.call(sendOther)
    await until(() =>
      events.some((e) => e.type === 'codex.turn.completed' && e.payload.turnId === resumed.turnId),
    )
    assert.equal(env.control.calls, 3)
    const turns = await client.call({ type: 'codex.thread.read', payload: { threadId: other } })
    assert.equal(turns.items.filter((i: Json) => i.kind === 'userMessage').length, 2)
    client.workspaceId = undefined
    assert.equal(
      (await client.call({ type: 'codex.thread.resume', payload: { threadId } })).thread.id,
      threadId,
    )
    assert.notEqual(
      (await client.call({ type: 'codex.thread.fork', payload: { threadId } })).thread.id,
      threadId,
    )
  },
)
test(
  '另一进程仍持有桌面会话时返回明确回执，用户选择分支后仅在分支发送一次',
  { skip: process.env.SKIP_CODEX === '1', timeout: 45000 },
  async (t) => {
    const env = await fixture()
    const store = new Store()
    const link = new DirectAgentTransport({ host: '127.0.0.1', port: 0, seed: randomBytes(32) })
    await link.listen()
    const agent = new Agent(env.opts, link, store, { history: true })
    const invite = agent.pair()
    const phone = new DirectClientTransport({
      mode: link.mode,
      endpoint: link.endpoint,
      seed: randomBytes(32),
      target: invite.agent,
      random: randomBytes,
      createSocket: (url: string) => new WebSocket(url),
    })
    const client = new RemoteClient(phone, invite.token)
    const desktop = await connect(env.opts, 'standalone')
    t.after(async () => {
      phone.disconnect()
      desktop.close()
      agent.sessions?.rpc.close()
      await link.close()
      store.close()
      await env.close()
    })
    let ready = false
    const completed = new Set<string>()
    client.onSync = () => {
      ready = true
    }
    client.onEvent = (e) => {
      if (e.type === 'codex.turn.completed') completed.add(e.payload.turnId)
    }
    agent.onCandidate = (id) => assert(agent.authorize(fingerprint(id), 'operator'))
    agent.attach(await connect(env.opts, 'standalone'))
    phone.connect()
    await until(() => ready)
    const original = new Sessions(desktop, env.opts.cwd, { owns: () => true, remember: () => {} }, () => {})
    const {
      thread: { id },
    } = await original.attach('start')
    desktop.on('notification', (m) => {
      if (m.method === 'turn/completed') completed.add(m.params.turn.id)
    })
    const first = await original.start(id, '原始消息', client.nextId())
    await until(() => completed.has(first.turnId))
    const send = (threadId: string, key: string) =>
      client.call({ type: 'codex.turn.start', payload: { threadId, text: '续聊' } }, key)
    const denied = client.nextId()
    await assert.rejects(send(id, denied), ThreadInUseError)
    await assert.rejects(send(id, denied), ThreadInUseError)
    const { receipt } = await client.call({ type: 'system.receipt', payload: { key: denied } })
    assert.equal(receipt.result.errorCode, 'THREAD_IN_USE')
    assert.equal(receipt.result.threadId, id)
    assert(!receipt.result.error.includes(id))
    assert.equal(env.control.calls, 1)
    assert.equal((await agent.sessions!.list()).threads.length, 1)
    const { thread: fork } = await client.call({ type: 'codex.thread.fork', payload: { threadId: id } })
    assert.notEqual(fork.id, id)
    const key = client.nextId()
    const { turnId } = await send(fork.id, key)
    assert.equal((await send(fork.id, key)).turnId, turnId)
    await until(() => completed.has(turnId))
    const questions = async (threadId: string) =>
      (await client.call({ type: 'codex.thread.read', payload: { threadId } })).items
        .filter((i: Json) => i.kind === 'userMessage')
        .map((i: Json) => i.text)
    assert.deepEqual(await questions(id), ['原始消息'])
    assert.deepEqual(await questions(fork.id), ['原始消息', '续聊'])
    assert.equal(env.control.calls, 2)
    desktop.close()
    await until(() => desktop.child.exitCode !== null)
    const retry = await send(id, client.nextId())
    await until(() => completed.has(retry.turnId))
    assert.deepEqual(await questions(id), ['原始消息', '续聊'])
    assert.equal(env.control.calls, 3)
  },
)
test(
  '桌面占用中向原会话排队，跨进程可见，按顺序执行且不重复',
  { skip: process.env.SKIP_CODEX === '1', timeout: 45000 },
  async (t) => {
    const env = await fixture()
    const store = new Store()
    const link = new DirectAgentTransport({ host: '127.0.0.1', port: 0, seed: randomBytes(32) })
    await link.listen()
    const agent = new Agent(env.opts, link, store, { history: true })
    const invite = agent.pair()
    const phone = new DirectClientTransport({
      mode: link.mode,
      endpoint: link.endpoint,
      seed: randomBytes(32),
      target: invite.agent,
      random: randomBytes,
      createSocket: (url: string) => new WebSocket(url),
    })
    const client = new RemoteClient(phone, invite.token)
    const desktop = await connect(env.opts, 'standalone', true)
    t.after(async () => {
      phone.disconnect()
      desktop.close()
      agent.sessions?.rpc.close()
      await link.close()
      store.close()
      await env.close()
    })
    let ready = false
    const completed = new Set<string>()
    client.onSync = () => {
      ready = true
    }
    client.onEvent = (e) => {
      if (e.type === 'codex.turn.completed') completed.add(e.payload.turnId)
    }
    agent.onCandidate = (id) => assert(agent.authorize(fingerprint(id), 'operator'))
    agent.attach(await connect(env.opts, 'standalone', true))
    phone.connect()
    await until(() => ready)
    const original = new Sessions(desktop, env.opts.cwd, { owns: () => true, remember: () => {} }, () => {})
    const {
      thread: { id },
    } = await original.attach('start')
    desktop.on('notification', (m) => {
      if (m.method === 'turn/completed') completed.add(m.params.turn.id)
    })
    const owner = identity(phone.opts.seed)
    const send = (mid: string, queueIfBusy = true, text = '手机追加') =>
      client.call(
        {
          type: 'codex.turn.start',
          payload: { threadId: id, text, queueIfBusy },
        },
        mid,
      )
    const snapshot = () => client.call({ type: 'codex.thread.read', payload: { threadId: id } })
    const native = async () => (await desktop.call('thread/queue/list', { threadId: id })).data
    env.control.hold = true
    await original.start(id, '电脑执行中', client.nextId())
    await until(() => env.control.calls === 1)
    await assert.rejects(send(client.nextId()), ThreadInUseError)
    agent.flags.queue = true
    await assert.rejects(send(client.nextId(), false), ThreadInUseError)
    store.allow(owner, 'viewer')
    await assert.rejects(send(client.nextId()), /设备权限不足/)
    store.allow(owner, 'operator')
    agent.sessions!.history = false
    await assert.rejects(send(client.nextId()), /授权范围/)
    agent.sessions!.history = true
    assert.equal((await native()).length, 0)
    const mid = client.nextId()
    const queued = await send(mid)
    assert(queued.queued && queued.queueId && !queued.turnId)
    assert.deepEqual(await send(mid), queued)
    assert.equal(queued.threadId, id)
    assert.equal((await native()).length, 1)
    assert.equal((await native())[0].clientUserMessageId, mid)
    const receipt = (await client.call({ type: 'system.receipt', payload: { key: mid } })).receipt
    assert.equal(receipt.result.result.queueId, queued.queueId)
    assert(!JSON.stringify(receipt).includes('手机追加'))
    const pending = await snapshot()
    assert.equal(pending.queue.items[0].preview, '手机追加')
    assert(!pending.items.some((i: Json) => i.kind === 'result' && i.text === '已停止'))
    const second = await send(client.nextId(), true, '第二条')
    assert(second.queued)
    assert.deepEqual(
      (await snapshot()).queue.items.map((i: Json) => i.preview),
      ['手机追加', '第二条'],
    )
    store.allow(owner, 'viewer')
    assert.equal((await snapshot()).queue, undefined)
    store.allow(owner, 'operator')
    assert.equal(env.control.calls, 1)
    env.control.hold = false
    await until(() => completed.size === 3)
    assert.equal((await native()).length, 0)
    const page = await snapshot()
    assert.deepEqual(page.queue.items, [])
    assert.deepEqual(
      page.items.filter((i: Json) => i.kind === 'userMessage').map((i: Json) => i.text),
      ['电脑执行中', '手机追加', '第二条'],
    )
    assert.equal((await agent.sessions!.list()).threads.length, 1)
    assert.equal(env.control.calls, 3)
    const idle = await send(client.nextId(), true, '空闲时追加')
    assert(idle.queued)
    assert.equal((await native()).length, 1)
    desktop.close()
    await until(() => desktop.child.exitCode !== null)
    await client.call({ type: 'codex.thread.resume', payload: { threadId: id } })
    await until(() => env.control.calls === 4)
    await until(() => completed.size >= 4)
    assert.equal((await snapshot()).queue.items.length, 0)
    assert.equal(env.control.calls, 4)
  },
)
test('远程任务拒绝额外权限，不接管无关桌面请求', (t) => {
  const rpc = new EventEmitter() as Rpc
  const replies: Json[] = []
  rpc.send = (m) => replies.push(JSON.parse(JSON.stringify(m)))
  const db = new Store()
  const s = new Sessions(rpc, process.cwd(), db, () => {})
  t.after(() => {
    rpc.emit('offline')
    db.close()
  })
  const common = { threadId: 'thread', turnId: 'turn', itemId: 'item' }
  s.attached.add('thread')
  s.active.set('thread', 'turn')
  const ask = (method: string, id: number, params: Json = {}) => {
    rpc.emit('request', { method, id, params: { ...common, ...params } })
  }
  ask('item/fileChange/requestApproval', 1)
  assert.deepEqual(replies.pop(), { id: 1, result: { decision: 'decline' } })
  ask('item/permissions/requestApproval', 2, { permissions: { network: { enabled: true } } })
  assert.deepEqual(replies.pop(), { id: 2, result: { permissions: {}, scope: 'turn' } })
  ask('item/tool/requestUserInput', 3)
  assert(replies.pop()?.error)
  rpc.mode = 'managed'
  ask('item/commandExecution/requestApproval', 4, { threadId: 'desktop' })
  assert.equal(replies.length, 0)
})
test('真实 CLI 一次性只读任务', { skip: process.env.SKIP_CODEX === '1', timeout: 40000 }, async (t) => {
  const env = await fixture()
  const cli = new CliAdapter()
  t.after(async () => {
    cli.running?.kill()
    await env.close()
  })
  const events: Json[] = []
  cli.run(env.opts, 'local', (type, data) => events.push({ type, ...data }))
  await until(() => !cli.running, 25000)
  assert.equal(events.at(-1)?.status, 'completed')
  assert(events.some((e) => e.item?.text === 'local-ok'))
})

test(
  '电脑创建并保存的会话须先开放历史，手机可直接在同一线程连续提问',
  { skip: process.env.SKIP_CODEX === '1', timeout: 45000 },
  async (t) => {
    const env = await fixture()
    const store = new Store()
    const desktop = await connect(env.opts, 'standalone')
    let rpc: Rpc | undefined
    t.after(async () => {
      desktop.close()
      rpc?.close()
      store.close()
      await env.close()
    })
    const { thread } = await desktop.call('thread/start', {
      cwd: env.opts.cwd,
      sandbox: 'read-only',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
    })
    let done = false
    desktop.on('notification', (m) => {
      if (m.method === 'turn/completed' && m.params.threadId === thread.id) done = true
    })
    await desktop.call('turn/start', {
      threadId: thread.id,
      input: [{ type: 'text', text: '电脑上开始的会话', text_elements: [] }],
    })
    await until(() => done)
    desktop.close()
    rpc = await connect(env.opts, 'standalone')
    const completed: string[] = []
    const sessions = new Sessions(rpc, env.opts.cwd, store, (type, p) => {
      if (type === 'codex.turn.completed') completed.push(p.turnId)
    })
    assert.equal(store.owns(thread.id), false)
    assert.equal((await sessions.list()).threads.length, 0)
    await assert.rejects(sessions.start(thread.id, '不可见', 'unavailable'), /范围/)
    sessions.history = true
    assert.equal((await sessions.list()).threads[0].id, thread.id)
    for (const msg of ['手机接续', '手机再问']) {
      const sent = await sessions.start(thread.id, msg, randomBytes(18).toString('hex'))
      await until(() => completed.includes(sent.turnId))
    }
    const history = await sessions.read(thread.id)
    assert.deepEqual(
      history.items.filter((i) => i.kind === 'userMessage').map((i) => i.text),
      ['电脑上开始的会话', '手机接续', '手机再问'],
    )
    assert.equal(env.control.calls, 3)
    assert(!store.owns(thread.id))
  },
)
