import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { discover } from '../packages/codex-adapter/runtime.ts'

export async function fixture(answer = 'local-ok') {
  const dir = mkdtempSync(join(tmpdir(), 'codex-remote-'))
  const home = join(dir, 'home'),
    cwd = join(dir, 'demo-project')
  mkdirSync(home)
  mkdirSync(cwd)
  const control = {
    stall: false,
    hold: false,
    calls: 0,
    selections: [] as { model: string; effort?: string }[],
  }
  const server = createServer((req, res) => {
    if (!req.url?.endsWith('/responses')) {
      res.writeHead(404).end()
      return
    }
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      if (req.headers['content-encoding']) return
      const body = JSON.parse(Buffer.concat(chunks).toString())
      control.selections.push({ model: body.model, effort: body.reasoning?.effort })
    })
    control.calls++
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const item = {
      id: 'msg_' + control.calls,
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: answer }],
    }
    const id = 'resp_' + control.calls
    function emit(type: string, data: object) {
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
    }
    emit('response.created', { response: { id, status: 'in_progress' } })
    if (control.stall) return
    emit('response.output_item.added', { output_index: 0, item: { ...item, content: [] } })
    let i = 0
    const output = Array.from(answer)
    const timer = setInterval(
      () => {
        if (control.hold) return
        if (i < output.length)
          emit('response.output_text.delta', {
            item_id: item.id,
            output_index: 0,
            content_index: 0,
            delta: output[i++],
          })
        else {
          clearInterval(timer)
          emit('response.output_item.done', { item, output_index: 0 })
          emit('response.completed', {
            response: {
              id,
              status: 'completed',
              output: [item],
              usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
            },
          })
          res.end()
        }
      },
      answer === 'local-ok' ? 3 : 85,
    )
    res.once('close', () => clearInterval(timer))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error('本地测试端点未就绪')
  writeFileSync(
    join(home, 'config.toml'),
    [
      'model_provider = "fixture"',
      'model = "gpt-5.4"',
      '[model_providers.fixture]',
      'name = "Local fixture"',
      'base_url = "http://127.0.0.1:' + addr.port + '/v1"',
      'wire_api = "responses"',
      'request_max_retries = 0',
      'stream_max_retries = 0',
    ].join('\n'),
  )
  const opts = discover(cwd, undefined, home)
  // Keep the mock Responses service local even when the test shell has an HTTP proxy.
  const previous = process.env.NO_PROXY
  process.env.NO_PROXY = [previous, '127.0.0.1', 'localhost', '::1'].filter(Boolean).join(',')
  return {
    opts,
    control,
    async close() {
      if (previous === undefined) delete process.env.NO_PROXY
      else process.env.NO_PROXY = previous
      server.closeAllConnections()
      server.close()
      await new Promise((r) => setTimeout(r, 600))
      rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
    },
  }
}
