import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Sessions } from '../packages/codex-adapter/sessions.ts'
import type { Rpc, Json } from '../packages/codex-adapter/runtime.ts'
import { groupTurns, blocks, describe } from '../apps/mobile/src/turns.ts'

test('队列拒绝已撤权设备，发送超时不会补投，会话队列只返回本机已确认的项', async () => {
  const rpc = new EventEmitter() as Rpc
  const calls: string[] = []
  rpc.call = async (method) => {
    calls.push(method)
    if (method === 'thread/read') return { thread: { id: 't', cwd: process.cwd(), status: { type: 'idle' } } }
    if (method === 'thread/queue/list')
      return {
        data: [
          { id: 'mine', clientUserMessageId: 'mid', input: [{ type: 'text', text: '公开测试' }] },
          { id: 'other', clientUserMessageId: 'mid', input: [{ type: 'text', text: 'other draft' }] },
        ],
      }
    throw Error('turn/start 超时')
  }
  const s = new Sessions(rpc, process.cwd(), { owns: () => true, remember: () => {} }, () => {})
  s.attached.add('t')
  s.active.set('t', 'turn')
  await assert.rejects(
    s.submit('t', 'test', 'mid', () => false, true),
    /权限/,
  )
  s.active.clear()
  await assert.rejects(
    s.submit('t', 'test', 'mid', () => true, true),
    /超时/,
  )
  assert.deepEqual(calls, ['thread/read', 'turn/start'])
  const snapshot = await s.queueSnapshot('t', (mid, id) => mid === 'mid' && id === 'mine')
  assert.deepEqual(snapshot.items, [{ id: 'mine', preview: '公开测试' }])
})
test('大量命令不会挤掉问题和回答，按轮折叠进度、工具和代码', async () => {
  const rpc = new EventEmitter() as Rpc
  const thread = { id: 'demo', cwd: process.cwd() }
  const items = [
    { id: 'q', type: 'userMessage', content: [{ type: 'text', text: '问题' }] },
    ...Array.from({ length: 120 }, (_, i) => ({
      type: 'commandExecution',
      id: String(i),
      command: 'echo',
      aggregatedOutput: 'x'.repeat(6000),
    })),
    { id: 'progress', type: 'agentMessage', phase: 'commentary', text: '分析中' },
    { id: 'a', type: 'agentMessage', phase: 'final_answer', text: '已处理' },
  ]
  rpc.call = async (method) =>
    method === 'thread/read' ? { thread } : { data: [{ id: 't', status: 'completed', items }] }
  const s = new Sessions(rpc, thread.cwd, { owns: () => true, remember: () => {} }, () => {})
  const page = await s.read(thread.id)
  assert(page.truncated)
  const [turn] = groupTurns(page.items)
  assert.deepEqual(
    turn.main.map((i) => i.text),
    ['问题', '已处理'],
  )
  assert.match(describe(turn.details), /命令/)
  assert.equal(turn.result?.text, '已完成')
  assert.equal(turn.details.at(-1)?.text, '分析中')
  const message = blocks('结论\n```ts\nlet x=1\n```\n下一步')
  assert.deepEqual(
    message.map((b) => b.code),
    [false, true, false],
  )
  assert.equal(message[1].label, 'ts')
  assert.equal(message[1].text, 'let x=1')
})
test('自动恢复时拒绝占用中的电脑会话、重复请求及中途撤回的授权', async () => {
  const rpc = new EventEmitter() as Rpc
  const thread = { id: 't', cwd: process.cwd(), status: { type: 'active' } }
  const calls: string[] = []
  rpc.call = async (method): Promise<Json> => {
    calls.push(method)
    return method === 'thread/read'
      ? { thread }
      : { thread, approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: { type: 'readOnly' } }
  }
  const s = new Sessions(rpc, thread.cwd, { owns: () => true, remember: () => {} }, () => {})
  await assert.rejects(s.start('t', 'text', 'key'), /运行/)
  thread.status.type = 'idle'
  const p = s.start('t', 'text', 'key', () => false)
  await Promise.all([assert.rejects(p, /权限/), assert.rejects(s.start('t', 'text', 'other'), /运行/)])
  assert.deepEqual(calls, ['thread/read', 'thread/read', 'thread/resume'])
})
