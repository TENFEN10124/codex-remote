import { relative, basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { ThreadInUse, launch, type Json, type Options, type Rpc } from './runtime.ts'

type Selection = { model?: string; effort?: string }
type ModelChoice = {
  model: string
  name: string
  efforts: string[]
  defaultEffort?: string
  isDefault: boolean
}
type Index = { remember: (id: string) => void; owns: (id: string) => boolean }
type Publish = (type: string, payload: Json) => void
export class Denied extends Error {}
class BusyThread extends Denied {}
const text = (s: unknown, size = 8000) => (typeof s === 'string' ? s.slice(0, size) : '')
const kinds = ['cli', 'appServer', 'vscode', 'exec']
export function itemView(item: Json) {
  let body = ''
  switch (item.type) {
    case 'userMessage':
      body = item.content
        ?.filter((i: Json) => i.type === 'text')
        .map((i: Json) => i.text)
        .join('\n')
      break
    case 'agentMessage':
    case 'plan':
      body = item.text
      break
    case 'imageView':
    case 'imageGeneration': {
      const path = item.type === 'imageView' ? item.path : item.savedPath
      body =
        typeof path === 'string' ? basename(path) : item.status === 'failed' ? '图片生成失败' : '生成图片'
      break
    }
    case 'commandExecution':
      body = [item.command, item.aggregatedOutput, item.exitCode == null ? '' : 'exit ' + item.exitCode]
        .filter(Boolean)
        .join('\n')
      break
    case 'fileChange':
      body = item.changes?.map((c: Json) => c.path).join('\n')
      break
    case 'mcpToolCall':
      body = item.server + ' / ' + item.tool
      break
    case 'dynamicToolCall':
    case 'collabAgentToolCall':
      body = item.tool
      break
    case 'webSearch':
      body = item.query
      break
    default:
      return null
  }
  const limit = item.type === 'commandExecution' ? 2400 : 16000
  return {
    id: item.id,
    kind: item.type,
    text: text(body, limit),
    status: item.status,
    phase: item.type === 'agentMessage' ? item.phase : undefined,
    clipped: body?.length > limit || undefined,
  }
}
export class Sessions {
  rpc: Rpc
  cwd: string
  index: Index
  publish: Publish
  history: boolean
  write: boolean
  attached = new Set<string>()
  starting = new Set<string>()
  private used = new Set<string>()
  active = new Map<string, string>()
  constructor(
    rpc: Rpc,
    cwd: string,
    index: Index,
    publish: Publish,
    history = false,
    write = false,
    standaloneListeners = true,
  ) {
    this.rpc = rpc
    this.cwd = cwd
    this.index = index
    this.publish = publish
    this.history = history
    this.write = write
    if (standaloneListeners) {
      rpc.on('notification', (m) => this.notification(m.method, m.params || {}))
      rpc.on('request', (m) => this.rejectRemoteRequest(m))
      rpc.on('offline', () => {
        this.offline()
        this.publish('system.offline', {})
      })
    }
  }
  offline() {
    this.active.clear()
    this.used.clear()
    this.attached.clear()
  }
  registerAttachments?: (threadId: string, row: Json, raw: Json) => void
  private catalog?: { choices: ModelChoice[]; expires: number }
  async models(refresh = false) {
    if (!refresh && this.catalog && this.catalog.expires > Date.now()) return this.catalog.choices
    const models = new Map<string, ModelChoice>()
    let cursor: string | undefined
    const seen = new Set<string>()
    do {
      const page = await this.rpc.call('model/list', { limit: 100, includeHidden: false, cursor }, 8000)
      for (const row of page.data) {
        const model = row.model || row.id
        if (row.hidden || typeof model !== 'string' || !model || model.length > 200) continue
        const efforts: string[] = []
        for (const option of row.supportedReasoningEfforts ?? []) {
          const effort = typeof option === 'string' ? option : option?.reasoningEffort
          if (typeof effort === 'string' && /^[a-z0-9_-]{1,40}$/i.test(effort) && !efforts.includes(effort))
            efforts.push(effort)
        }
        models.set(model, {
          model,
          name: text(row.displayName, 100) || model,
          efforts,
          defaultEffort: efforts.includes(row.defaultReasoningEffort)
            ? row.defaultReasoningEffort
            : efforts[0],
          isDefault: row.isDefault === true,
        })
      }
      cursor = page.nextCursor
      if (!cursor || seen.has(cursor)) break
      seen.add(cursor)
    } while (seen.size < 5)
    const choices = [...models.values()]
    this.catalog = { choices, expires: Date.now() + 60000 }
    return choices
  }
  private async selection({ model, effort }: Selection): Promise<Selection> {
    if (!model && !effort) return {}
    const choice = (await this.models()).find((x) => x.model === model)
    if (!choice || (effort && !choice.efforts.includes(effort)))
      throw new Denied('模型或思考强度不可用，请刷新后重新选择')
    return { model: choice.model, effort: effort ?? choice.defaultEffort }
  }
  policy() {
    return {
      cwd: this.cwd,
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandbox: this.write ? 'workspace-write' : 'read-only',
    }
  }
  visible(t: Json) {
    return (
      !!t &&
      typeof t.cwd === 'string' &&
      relative(this.cwd, t.cwd) === '' &&
      (this.history || this.index.owns(t.id))
    )
  }
  summary(t: Json) {
    return {
      id: t.id,
      title: text(t.name || t.preview || '新会话', 90),
      source: this.index.owns(t.id) ? 'remote' : text(t.source) || 'other',
      status: t.status?.type,
      updated: t.updatedAt,
      attached: this.attached.has(t.id),
    }
  }
  async list(cursor?: string) {
    const r = await this.rpc.call('thread/list', {
      cursor,
      limit: 30,
      sourceKinds: kinds,
      modelProviders: [],
      cwd: this.cwd,
    })
    return {
      threads: r.data.filter((t: Json) => this.visible(t)).map((t: Json) => this.summary(t)),
      cursor: r.nextCursor,
    }
  }
  async inspect(threadId: string) {
    const { thread } = await this.rpc.call('thread/read', { threadId })
    if (thread?.id !== threadId || !this.visible(thread)) throw new Denied('会话不属于当前授权范围')
    return thread
  }
  async read(threadId: string, cursor?: string) {
    const thread = await this.inspect(threadId)
    const result = await this.rpc.call('thread/turns/list', {
      threadId,
      cursor,
      limit: 6,
      itemsView: 'full',
      sortDirection: 'desc',
    })
    // Reserve space for both sides of the conversation before any command output.
    const rows: Json[] = []
    const sources = new Map<Json, Json>()
    const labels: Record<string, string> = { completed: '已完成', failed: '执行失败', interrupted: '已停止' }
    for (const turn of [...result.data].reverse()) {
      for (const raw of turn.items) {
        const item = itemView(raw)
        if (item) {
          const row = { ...item, turnId: turn.id }
          rows.push(row)
          sources.set(row, raw)
        }
      }
      // A second process reports an unfinished desktop turn as interrupted
      // until the owner persists its final status.
      const pending =
        turn.status === 'interrupted' &&
        thread.status?.type === 'notLoaded' &&
        !cursor &&
        turn.id === result.data[0]?.id
      if (labels[turn.status])
        rows.push({
          id: turn.id,
          turnId: turn.id,
          kind: 'result',
          text: pending ? '桌面结果未同步或任务已中断' : labels[turn.status],
        })
    }
    const priority = (i: Json) =>
      i.kind === 'userMessage' ||
      i.kind === 'result' ||
      i.kind === 'imageGeneration' ||
      (i.kind === 'agentMessage' && i.phase !== 'commentary')
        ? 0
        : i.kind === 'plan' || i.kind === 'agentMessage'
          ? 1
          : 2
    let budget = 56000
    let truncated = false
    const keep = new Set<Json>()
    for (const row of rows
      .slice()
      .reverse()
      .sort((a, b) => priority(a) - priority(b))) {
      if (budget <= 250) {
        truncated = true
        break
      }
      budget -= 250
      if (row.text.length > budget) {
        row.text = row.text.slice(0, budget)
        row.clipped = true
      }
      budget -= row.text.length
      const raw = sources.get(row)
      if (raw) this.registerAttachments?.(threadId, row, raw)
      keep.add(row)
    }
    return {
      thread: this.summary(thread),
      items: rows.filter((row) => keep.has(row)),
      cursor: result.nextCursor,
      truncated,
    }
  }
  async attach(method: 'start' | 'resume' | 'fork', id?: string) {
    if (id) {
      const current = await this.inspect(id)
      if (current.status?.type === 'active' || this.active.has(id))
        throw new BusyThread('该会话正在运行，请等待完成')
      if (method === 'resume' && this.attached.has(id)) return { thread: this.summary(current) }
    }
    const r = await this.rpc.call('thread/' + method, {
      ...this.policy(),
      ...(id ? { threadId: id, excludeTurns: true } : {}),
    })
    const t = r.thread
    if (
      !t?.id ||
      (method === 'resume' && t.id !== id) ||
      relative(this.cwd, t.cwd) !== '' ||
      r.approvalPolicy !== 'on-request' ||
      r.approvalsReviewer !== 'user' ||
      r.sandbox?.type !== (this.write ? 'workspaceWrite' : 'readOnly')
    ) {
      if (t?.id) void this.rpc.call('thread/unsubscribe', { threadId: t.id }).catch(() => {})
      throw new Denied('运行时权限或工作区与本机策略不符')
    }
    if (method !== 'resume') this.index.remember(t.id)
    this.attached.add(t.id)
    if (method !== 'start') this.used.add(t.id)
    const thread = this.summary(t)
    this.publish('codex.thread.started', { thread })
    return { thread }
  }
  // A busy check or a rejected resume happens before turn/start. Never
  // enqueue after an ambiguous turn/start result (timeouts, lost replies).
  async submit(
    threadId: string,
    value: string,
    messageId: string,
    authorized: () => boolean,
    queueIfBusy: boolean,
    options: Selection = {},
  ) {
    try {
      return await this.start(threadId, value, messageId, authorized, options)
    } catch (e) {
      if (!queueIfBusy || !(e instanceof ThreadInUse || e instanceof BusyThread)) throw e
    }
    await this.inspect(threadId)
    if (!authorized()) throw new Denied('设备权限已更改，请刷新后重试')
    const { queuedSubmission } = await this.rpc
      .call('thread/queue/add', {
        threadId,
        input: [{ type: 'text', text: value, text_elements: [] }],
        clientUserMessageId: messageId,
      })
      .catch((e: unknown) => {
        if (e instanceof Error && /^Codex RPC -(32601|32600|32602)$/.test(e.message))
          throw new Denied('当前 Codex 未接受排队请求。请检查版本或使用分支发送。')
        throw e
      })
    if (!queuedSubmission?.id || queuedSubmission.clientUserMessageId !== messageId)
      throw new Denied('未确认排队结果，请先在电脑核对原会话队列，勿重复提交')
    return {
      threadId,
      queued: true,
      queueId: queuedSubmission.id,
      ...(options.model ? { usesThreadSettings: true } : {}),
    }
  }
  async queueSnapshot(threadId: string, own: (mid: string, id: string) => boolean) {
    const { data, nextCursor } = await this.rpc.call('thread/queue/list', { threadId, limit: 100 }, 5000)
    // Expose only the requesting device's pending submissions, never other drafts.
    const items = data
      .filter(
        (item: Json) =>
          typeof item.clientUserMessageId === 'string' && own(item.clientUserMessageId, item.id),
      )
      .map((item: Json) => ({
        id: item.id,
        preview: text(item.input?.find((i: Json) => i.type === 'text')?.text, 80),
      }))
    return { items, more: !!nextCursor }
  }
  async start(
    threadId: string,
    value: string,
    messageId: string,
    authorized = () => true,
    options: Selection = {},
  ) {
    if (this.starting.has(threadId)) throw new Denied('已有请求运行中，请稍后再试')
    if (this.active.has(threadId)) throw new BusyThread('已有任务运行中')
    this.starting.add(threadId)
    try {
      const override = await this.selection(options)
      if (!this.attached.has(threadId)) await this.attach('resume', threadId)
      else if (this.used.has(threadId)) {
        const current = await this.inspect(threadId)
        if (current.status?.type === 'active') throw new BusyThread('电脑正在处理此会话，请等待完成')
      }
      if (!authorized()) throw new Denied('设备权限已更改，请刷新后重试')
      if (this.active.has(threadId)) throw new BusyThread('已有任务运行中')
      if (!this.attached.has(threadId)) throw new Denied('会话状态已变化，请刷新后重试')
      const sandboxPolicy = this.write
        ? {
            type: 'workspaceWrite',
            writableRoots: [this.cwd],
            networkAccess: false,
            excludeTmpdirEnvVar: true,
            excludeSlashTmp: true,
          }
        : { type: 'readOnly', networkAccess: false }
      const { turn } = await this.rpc.call('turn/start', {
        ...override,
        threadId,
        clientUserMessageId: messageId,
        input: [{ type: 'text', text: value, text_elements: [] }],
        cwd: this.cwd,
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandboxPolicy,
      })
      return { turnId: turn.id, threadId }
    } finally {
      this.starting.delete(threadId)
    }
  }
  async interrupt(threadId: string, turnId: string) {
    if (this.active.get(threadId) !== turnId) throw new Denied('任务已结束或尚未启动')
    await this.rpc.call('turn/interrupt', { threadId, turnId })
    return { threadId, turnId }
  }
  notification(method: string, p: Json) {
    const threadId = p.threadId
    if (!this.attached.has(threadId)) return
    if (method === 'thread/closed') {
      this.attached.delete(threadId)
      this.used.delete(threadId)
      this.active.delete(threadId)
      return
    }
    if (method === 'turn/started') {
      this.used.add(threadId)
      this.active.set(threadId, p.turn.id)
      this.publish('codex.turn.started', { threadId, turnId: p.turn.id })
      return
    }
    if (method === 'turn/completed') {
      if (this.active.get(threadId) === p.turn.id) this.active.delete(threadId)
      this.publish('codex.turn.completed', { threadId, turnId: p.turn.id, status: p.turn.status })
      return
    }
    const base = { threadId, turnId: p.turnId }
    if (method === 'item/started' || method === 'item/completed') {
      const item = itemView(p.item)
      if (!item) return
      if (method === 'item/completed') this.registerAttachments?.(threadId, item, p.item)
      this.publish('codex.' + method.replace('/', '.'), { ...base, item })
    } else if (method === 'item/agentMessage/delta') {
      this.publish('codex.item.delta', {
        ...base,
        id: p.itemId,
        kind: method.split('/')[1],
        text: text(p.delta),
      })
    } else if (method === 'error' && !p.willRetry) this.publish('codex.turn.failed', base)
  }
  rejectRemoteRequest(m: Json) {
    // Requests for unrelated desktop tasks belong to their own client.
    if (this.rpc.mode === 'managed' && !this.attached.has(m.params?.threadId)) return
    if (m.method === 'item/permissions/requestApproval') {
      this.rpc.send({ id: m.id, result: { permissions: {}, scope: 'turn' } })
    } else if (
      ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(m.method)
    ) {
      this.rpc.send({ id: m.id, result: { decision: 'decline' } })
    } else this.rpc.send({ id: m.id, error: { code: -32601, message: 'Remote input is unavailable' } })
  }
}

export class CliAdapter {
  running?: ReturnType<typeof launch>
  run(opts: Options, input: string, publish: Publish) {
    if (this.running) throw new Denied('CLI 任务正在运行')
    const child = (this.running = launch(opts, [
      'exec',
      '--json',
      '--ephemeral',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      '-',
    ]))
    child.stderr.resume()
    const turnId = randomUUID()
    const base = { threadId: 'cli', turnId }
    publish('codex.turn.started', base)
    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      try {
        const msg = JSON.parse(line)
        if (msg.type === 'item.completed' && msg.item?.type === 'agent_message')
          publish('codex.item.completed', {
            ...base,
            item: { id: msg.item.id, kind: 'agentMessage', text: text(msg.item.text, 16000) },
          })
      } catch {}
    })
    const stop = setTimeout(() => child.kill(), 180000)
    child.once('error', () => child.kill())
    child.once('close', (code) => {
      clearTimeout(stop)
      this.running = undefined
      publish('codex.turn.completed', { ...base, status: code === 0 ? 'completed' : 'failed' })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    return base
  }
}
