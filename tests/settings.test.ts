import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { respond } from '../apps/desktop-agent/settings.ts'
import { openPanel } from '../apps/desktop-agent/panel.ts'
import type { Json } from '../packages/codex-adapter/runtime.ts'

test('插件设置只提供一个无参数的打开配置按钮，读取页面不会启动服务', async () => {
  let launches = 0
  async function request(method: string, params: Json = {}): Promise<Json> {
    const reply = await respond({ jsonrpc: '2.0', id: 1, method, params }, 'test', async () => {
      launches++
    })
    assert(reply)
    return reply
  }
  const { result: discovery } = await request('server/discover')
  const cap = discovery.capabilities.extensions['openai/settings']
  assert.deepEqual((await request('initialize')).result.capabilities.experimental['openai/settings'], cap)
  const {
    result: { tools },
  } = await request('tools/list')
  const {
    result: { structuredContent: page },
  } = await request('tools/call', { name: cap.readTool, arguments: {} })
  assert.equal(page.layout[0].items.length, 1)
  const item = page.layout[0].items[0]
  assert.equal(item.kind, 'tool')
  const action = tools.find((t: Json) => t.name === item.tool)
  assert.equal(action.title, '打开配置')
  assert.equal(action.inputSchema.additionalProperties, false)
  assert.deepEqual(action._meta.ui.visibility, ['app'])
  for (const params of [
    { name: item.tool, arguments: { workspace: 'untrusted' } },
    { name: cap.updateTool, arguments: { set: { write: true } } },
    { name: 'start', arguments: {} },
  ])
    assert.equal((await request('tools/call', params)).error.code, -32602)
  assert.equal(launches, 0)
  const result = await request('tools/call', { name: item.tool, arguments: {} })
  assert.match(result.result.content[0].text, /已打开连接设置/)
  assert.equal(launches, 1)
  const failed = await respond(
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: item.tool } },
    'test',
    async () => {
      throw Error('private')
    },
  )
  assert(failed && 'result' in failed && (failed.result as Json).isError)
  assert(!JSON.stringify(failed).includes('private'))
})
test('从管理页启动仅首次进入设置，无项目时不启动或配对，工作区权限预设为开启', async (t) => {
  const previous = process.env.CODEX_HOME
  process.env.CODEX_HOME = join(tmpdir(), 'codex-remote-empty-' + randomUUID())
  t.after(() => {
    if (previous === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = previous
  })
  const panel = await openPanel(undefined, true)
  t.after(() => panel.close())
  const u = new URL(panel.url)
  for (const initial of [true, false]) {
    const ws = new WebSocket('ws://' + u.host + '/panel', { origin: u.origin })
    await once(ws, 'open')
    ws.send(u.hash.slice(1))
    const msg = JSON.parse((await once(ws, 'message'))[0].toString())
    assert.equal(msg.openSettings, initial)
    assert.equal(msg.state.workspace, '')
    assert(!msg.state.active && !msg.state.expires)
    assert(Object.values(msg.state.flags).every((v) => v === true))
    ws.close()
    await once(ws, 'close')
  }
})
