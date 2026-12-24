import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { request } from '../packages/protocol/index.ts'
import { Sessions } from '../packages/codex-adapter/sessions.ts'
import type { Rpc, Json } from '../packages/codex-adapter/runtime.ts'

test('拒绝已移除的 Git、审批指令和越界配置字段', () => {
  const valid = (type: string, payload: Json) =>
    request.safeParse({ version: 1, messageId: '0123456789abcdef', action: { type, payload } }).success
  assert(!valid('workspace.diff.get', {}))
  assert(
    !valid('codex.approval.respond', {
      threadId: 't',
      turnId: 'a',
      itemId: 'i',
      approvalId: 'x',
      decision: 'accept',
    }),
  )
  assert(valid('codex.model.list', {}))
  assert(!valid('codex.turn.start', { threadId: 't', text: 'x', model: 'm', provider: 'any' }))
})
test('模型分页和隐藏项、强度校验、默认值及原生队列', async () => {
  const rpc = new EventEmitter() as Rpc
  const calls: Json[] = []
  rpc.call = async (method, params = {}) => {
    if (method === 'model/list')
      return params.cursor
        ? { data: [{ model: 'second', supportedReasoningEfforts: ['low'] }] }
        : {
            data: [
              { model: 'secret', hidden: true },
              {
                model: 'one',
                displayName: 'One',
                defaultReasoningEffort: 'high',
                supportedReasoningEfforts: [{ reasoningEffort: 'high' }, { reasoningEffort: 'medium' }],
              },
            ],
            nextCursor: 'next',
          }
    if (method === 'thread/read') return { thread: { id: 't', cwd: process.cwd(), status: { type: 'idle' } } }
    calls.push(params)
    if (method === 'turn/start') return { turn: { id: 'turn' } }
    if (method === 'thread/queue/add') return { queuedSubmission: { clientUserMessageId: 'mid', id: 'q' } }
    throw Error(method)
  }
  const s = new Sessions(rpc, process.cwd(), { owns: () => true, remember: () => {} }, () => {})
  s.attached.add('t')
  assert.deepEqual(
    (await s.models()).map((m) => m.model),
    ['one', 'second'],
  )
  for (const options of [{ model: 'secret' }, { effort: 'high' }, { model: 'second', effort: 'high' }])
    await assert.rejects(
      s.start('t', 'a', 'mid', () => true, options),
      /强度/,
    )
  assert.equal(calls.length, 0)
  await s.start('t', 'a', 'mid', () => true, { model: 'one' })
  assert.equal(calls[0].effort, 'high')
  await s.start('t', 'b', 'mid2', () => true, { model: 'second', effort: 'low' })
  assert.equal(calls[1].model, 'second')
  assert.equal(calls[1].effort, 'low')
  await s.start('t', 'c', 'mid3')
  assert(!('model' in calls[2]) && !('effort' in calls[2]))
  s.active.set('t', 'turn')
  const result = await s.submit('t', 'queued', 'mid', () => true, true, { model: 'one', effort: 'medium' })
  assert('usesThreadSettings' in result && result.usesThreadSettings)
  assert(!('model' in calls[3]) && !('effort' in calls[3]))
})
