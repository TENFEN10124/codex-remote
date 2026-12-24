import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connect, type Rpc } from '../packages/codex-adapter/runtime.ts'
import { fixture } from '../scripts/fixture.ts'

test(
  '真实 Codex 进程 + 隔离的本地 Responses 服务，创建、流式执行、恢复和中断',
  { timeout: 60000, skip: process.env.SKIP_CODEX === '1' },
  async (t) => {
    const env = await fixture()
    const { opts } = env
    const { cwd } = opts
    let rpc: Rpc | undefined
    t.after(async () => {
      rpc?.close()
      await env.close()
    })
    rpc = await connect(opts, 'standalone')
    const params = { cwd, sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user' }
    const { thread } = await rpc.call('thread/start', params)
    const timeline: string[] = []
    function complete(rpc: Rpc) {
      return new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('超时 ' + timeline.join(','))), 20000).unref()
        const listener = (m: any) => {
          if (m.params.threadId !== thread.id) return
          timeline.push(m.method)
          if (m.method === 'turn/completed') {
            clearTimeout(timer)
            rpc.off('notification', listener)
            resolve(m.params.turn)
          }
        }
        rpc.on('notification', listener)
      })
    }
    const done = complete(rpc)
    const input = { threadId: thread.id, input: [{ type: 'text', text: 'local', text_elements: [] }] }
    await rpc.call('turn/start', input)
    const first = await done
    assert.equal(first.status, 'completed', first.error?.message)
    assert(timeline.includes('item/agentMessage/delta'), timeline.join(','))
    rpc.close()
    rpc = await connect(opts, 'standalone')
    const resumed = await rpc.call('thread/resume', { ...params, threadId: thread.id, excludeTurns: true })
    assert.equal(resumed.thread.id, thread.id)
    const turns = await rpc.call('thread/turns/list', { threadId: thread.id, itemsView: 'full' })
    assert(turns.data.some((turn: any) => turn.items.some((item: any) => item.text === 'local-ok')))
    env.control.stall = true
    const stopped = complete(rpc)
    const { turn } = await rpc.call('turn/start', input)
    await new Promise((r) => setTimeout(r, 250))
    await rpc.call('turn/interrupt', { threadId: thread.id, turnId: turn.id })
    assert.equal((await stopped).status, 'interrupted')
  },
)
