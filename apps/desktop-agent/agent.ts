import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { basename, relative } from 'node:path'
import { hostname } from 'node:os'
import { encode, identity, fingerprint } from '../../packages/crypto/index.ts'
import {
  request,
  type Request,
  type Role,
  type Invitation,
  type RemoteEvent,
} from '../../packages/protocol/index.ts'
import type { DirectAgentTransport } from '../../packages/protocol/direct.ts'
import { Sessions, Denied, CliAdapter } from '../../packages/codex-adapter/sessions.ts'
import { ThreadInUse, type Json, type Options, type Rpc } from '../../packages/codex-adapter/runtime.ts'
import { exportFile, Attachments } from './workspace.ts'
import { Store } from './store.ts'

export type Flags = {
  history?: boolean
  queue?: boolean
  write?: boolean
  files?: boolean
  attachments?: boolean
  cli?: boolean
}
const workspaceKey = (project: Options) => createHash('sha256').update(project.cwd).digest('hex').slice(0, 24)
const mutations = new Set([
  'codex.thread.start',
  'codex.thread.resume',
  'codex.thread.fork',
  'codex.turn.start',
  'codex.turn.interrupt',
  'codex.cli.run',
])
export class Agent {
  transport: DirectAgentTransport
  store: Store
  opts: Options
  flags: Flags
  sessions?: Sessions
  readonly projects = new Map<string, Options>()
  private names = new Map<string, string>()
  private runtimes = new Map<string, Sessions>()
  private attachments = new Attachments()
  cli = new CliAdapter()
  invite?: Invitation
  candidate?: string
  epoch = randomUUID()
  cursor = 0
  journal: RemoteEvent[] = []
  size = 0
  online = new Set<string>()
  inflight = new Map<string, number>()
  onCandidate = (id: string) =>
    console.log('核对手机指纹', fingerprint(id), '，匹配后输入 allow 指纹 viewer|operator')
  constructor(
    opts: Options,
    transport: DirectAgentTransport,
    store: Store,
    flags: Flags = {},
    extra: Options[] = [],
    names: Record<string, string> = {},
  ) {
    this.projects.set('', opts)
    for (const project of extra) this.projects.set(workspaceKey(project), project)
    this.setNames(names)
    this.transport = transport
    this.store = store
    this.opts = opts
    this.flags = flags
    transport.onPeer = (id, up) => {
      if (!up) {
        this.online.delete(id)
        if (this.candidate === id) this.candidate = undefined
      }
    }
    transport.onMessage = (id, m) => void this.receive(id, m)
  }
  private createRuntime(rpc: Rpc, workspaceId: string, project: Options) {
    const runtime: Sessions = new Sessions(
      rpc,
      project.cwd,
      this.store,
      (type, p) => {
        if (this.runtimes.get(workspaceId) === runtime) this.publish(type, { ...p, workspaceId })
      },
      !!this.flags.history,
      !!this.flags.write,
      false,
    )
    if (this.flags.attachments)
      runtime.registerAttachments = (thread, row, raw) =>
        this.attachments.register(workspaceId, project.cwd, thread, row, raw)
    return runtime
  }
  private setNames(names: Record<string, string>) {
    let changed = false
    // Bound the extra bytes contributed by labels in the encrypted sync reply.
    let budget = 64000
    for (const [id, project] of this.projects) {
      const label = names[project.cwd]
      const bytes = label ? Buffer.byteLength(JSON.stringify(label)) * (id ? 1 : 2) : 0
      const name = label && bytes <= budget ? label : basename(project.cwd)
      if (bytes <= budget) budget -= bytes
      if (this.names.get(id) === name) continue
      this.names.set(id, name)
      changed = true
    }
    return changed
  }
  updateProjects(extra: Options[], names: Record<string, string>) {
    const next = new Map(extra.map((p) => [workspaceKey(p), p]))
    let changed = false
    for (const id of this.projects.keys()) {
      if (!id || next.has(id)) continue
      this.projects.delete(id)
      this.names.delete(id)
      const runtime = this.runtimes.get(id)
      this.runtimes.delete(id)
      if (runtime) {
        runtime.offline()
      }
      changed = true
    }
    for (const [id, p] of next) {
      if (this.projects.has(id)) continue
      this.projects.set(id, p)
      if (this.sessions) this.runtimes.set(id, this.createRuntime(this.sessions.rpc, id, p))
      changed = true
    }
    const renamed = this.setNames(names)
    if (!changed && !renamed) return
    if (changed) {
      this.journal = this.journal.filter((e) => this.projects.has(e.payload.workspaceId ?? ''))
      this.size = this.journal.reduce((n, e) => n + JSON.stringify(e).length, 0)
    }
    // Existing Android clients resync the workspace list on system.ready.
    if (this.sessions && !this.sessions.rpc.closed)
      this.publish('system.ready', { mode: this.sessions.rpc.mode })
  }
  attach(rpc: Rpc) {
    const scopes = new Map<string, Sessions>()
    for (const [workspaceId, project] of this.projects)
      scopes.set(workspaceId, this.createRuntime(rpc, workspaceId, project))
    this.runtimes = scopes
    const primary = (this.sessions = scopes.get('')!)
    // Each RPC request gets exactly one response, even with multiple directories.
    const owner = (m: Json) => [...scopes.values()].find((s) => s.attached.has(m.params?.threadId))
    rpc.on('notification', (m) => owner(m)?.notification(m.method, m.params))
    rpc.on('request', (m) => (owner(m) ?? primary).rejectRemoteRequest(m))
    rpc.on('offline', () => {
      for (const s of scopes.values()) s.offline()
      if (scopes === this.runtimes) this.publish('system.offline', {})
    })
    this.publish('system.ready', { mode: rpc.mode })
  }
  cancelPair() {
    this.invite = undefined
    this.candidate = undefined
  }
  pair(endpoint = this.transport.endpoint): Invitation {
    if (endpoint !== this.transport.endpoint && !this.transport.opts.tunnels?.includes(endpoint))
      throw Error('请选择已配置的入口')
    this.candidate = undefined
    return (this.invite = {
      v: 2,
      endpoint,
      mode: this.transport.mode,
      agent: identity(this.transport.opts.seed),
      token: encode(randomBytes(32)),
      expires: Date.now() + 120000,
    })
  }
  authorize(code: string, role: Role) {
    const id = this.candidate
    if (
      !this.invite ||
      this.invite.expires <= Date.now() ||
      !id ||
      fingerprint(id) !== code ||
      !['viewer', 'operator'].includes(role)
    )
      return false
    this.invite = undefined
    this.candidate = undefined
    this.store.allow(id, role)
    this.transport.send(id, { type: 'pairing.confirm', role })
    return true
  }
  revoke(code: string) {
    const device = this.store.devices().find((d) => fingerprint(d.id) === code)
    if (!device) return false
    if (this.candidate === device.id) this.cancelPair()
    this.store.revoke(device.id)
    this.online.delete(device.id)
    this.transport.send(device.id, { type: 'device.revoked' })
    this.transport.revoke(device.id)
    return true
  }
  publish(type: string, payload: Json) {
    const event = { type, payload, cursor: ++this.cursor }
    this.journal.push(event)
    this.size += JSON.stringify(event).length
    while (this.journal.length > 1000 || this.size > 400000)
      this.size -= JSON.stringify(this.journal.shift()).length
    for (const id of this.online) this.transport.send(id, { type: 'event', epoch: this.epoch, event })
  }
  sync(id: string, role: Role, p: Json) {
    if (!this.online.has(id)) this.store.seen(id, this.transport.mode)
    this.online.add(id)
    const runtime = this.sessions
    const events = this.journal.filter((e) => e.cursor > p.cursor)
    const reset =
      p.epoch !== this.epoch ||
      p.cursor > this.cursor ||
      p.cursor < (this.journal[0]?.cursor ?? 1) - 1 ||
      JSON.stringify(events).length > 50000
    return {
      role,
      epoch: this.epoch,
      cursor: this.cursor,
      reset,
      events: reset ? [] : events,
      approvalIds: [], // Older clients expect an array.
      modelSelection: true,
      active: [...this.runtimes.values()].flatMap((s) => [...s.active.entries()]),
      directChat: true,
      workspaces: [...this.projects].map(([id, project]) => ({
        id,
        name: this.names.get(id),
        path: project.cwd,
        running: this.runtimes.get(id)?.active.size || 0,
      })),
      mode: !runtime || runtime.rpc.closed ? (this.flags.cli ? 'cli' : 'offline') : runtime.rpc.mode,
      workspace: this.names.get(''),
      name: hostname(),
      flags: this.flags,
    }
  }
  async receive(id: string, input: unknown) {
    const parsed = request.safeParse(input)
    if (!parsed.success) return
    const req = parsed.data
    const ackId = req.messageId
    const reply = (data: Json) => this.transport.send(id, { type: 'system.ack', ackId, ...data })
    if (req.action.type === 'pairing.request') {
      if (
        !this.invite ||
        this.invite.expires <= Date.now() ||
        this.invite.token !== req.action.payload.token ||
        (this.candidate && this.candidate !== id)
      )
        return void reply({ error: '配对邀请无效或已过期' })
      if (!this.candidate) {
        this.candidate = id
        this.onCandidate(id)
      }
      reply({ result: { pending: true } })
      return
    }
    const role = this.store.role(id)
    if (!role) return void reply({ error: '设备尚未授权或已撤销' })
    if ((this.inflight.get(id) || 0) >= 6) return void reply({ error: '请求过多' })
    this.inflight.set(id, (this.inflight.get(id) || 0) + 1)
    let reserved = false
    try {
      const type = req.action.type
      if (!this.projects.has(req.workspaceId ?? '')) throw new Denied('工作区未授权，请刷新目录列表')
      if (mutations.has(type)) {
        const receiptType = req.workspaceId ? type + '@' + req.workspaceId : type
        if (role === 'viewer') throw new Denied('设备权限不足')
        if (!this.store.reserve(id, ackId, receiptType)) {
          const prev = this.store.receipt(id, ackId)
          if (!prev?.result || prev.type !== receiptType)
            throw new Denied('请求已登记，请核对会话历史，勿重复提交')
          reply({ ...prev.result, duplicate: true })
          return
        }
        reserved = true
        this.store.audit(id, receiptType)
      }
      const result = await this.dispatch(id, role, req)
      if (reserved) {
        const safe = result.thread ? { thread: { id: result.thread.id } } : result
        this.store.finish(id, ackId, { result: safe })
      }
      if (!this.projects.has(req.workspaceId ?? '')) throw new Denied('工作区已停止共享')
      if (this.store.role(id) === role) reply({ result })
    } catch (e) {
      const failure =
        e instanceof ThreadInUse &&
        (req.action.type === 'codex.turn.start' || req.action.type === 'codex.thread.resume')
          ? {
              error: e.message,
              errorCode: 'THREAD_IN_USE',
              threadId: req.action.payload.threadId,
              workspaceId: req.workspaceId,
            }
          : { error: e instanceof Denied ? e.message : '操作未能确认，请检查运行时、仓库或会话记录' }
      if (reserved) this.store.finish(id, ackId, failure)
      if (this.store.role(id) === role) reply(failure)
    } finally {
      const left = (this.inflight.get(id) || 1) - 1
      if (left) this.inflight.set(id, left)
      else this.inflight.delete(id)
    }
  }
  async dispatch(id: string, role: Role, req: Request): Promise<Json> {
    const a = req.action
    const { flags } = this
    const scope = req.workspaceId ?? ''
    const opts = this.projects.get(scope)
    if (!opts) throw new Denied('工作区未授权')
    if (!a.type.startsWith('system.') && relative(opts.cwd, realpathSync.native(opts.cwd)) !== '')
      throw new Denied('项目路径已变化，请在电脑重新设置')
    const owner = scope ? id + '@' + scope : id
    switch (a.type) {
      case 'pairing.request':
        throw new Denied('请重新配对')
      case 'system.sync':
        return this.sync(id, role, a.payload)
      case 'system.receipt':
        return { receipt: this.store.receipt(id, a.payload.key) }
      case 'workspace.file.chunk':
        if ((!flags.files && !flags.attachments) || role === 'viewer') throw new Denied('未开启文件下载')
        return { data: this.transport.takeChunk(owner, a.payload.handle) }
      case 'workspace.file.get':
        if (!flags.files || role === 'viewer') throw new Denied('未开启文件下载')
        return exportFile(opts.cwd, a.payload.path, (chunks) => this.transport.putChunks(owner, chunks))
      case 'codex.cli.run':
        if (!flags.cli || scope) throw new Denied('未开启 CLI')
        return this.cli.run(opts, a.payload.text, (t, p) => this.publish(t, p))
    }
    const s = this.runtimes.get(scope)
    if (!s || s.rpc.closed) throw new Denied('Codex 暂时离线')
    switch (a.type) {
      case 'workspace.attachment.get': {
        if (!flags.attachments || role === 'viewer') throw new Denied('电脑未开放会话附件')
        const { threadId, handle } = a.payload
        await s.inspect(threadId)
        if (this.runtimes.get(scope) !== s || this.store.role(id) !== role)
          throw new Denied('工作区或权限已变化')
        try {
          return await this.attachments.get(scope, opts.cwd, threadId, handle, (chunks) =>
            this.transport.putChunks(owner, chunks),
          )
        } catch {
          throw new Denied('附件已过期、不在允许范围或超过 4 MiB，请刷新对话或在电脑查看。')
        }
      }
      case 'codex.model.list':
        return { models: await s.models(true) }
      case 'codex.thread.list':
        return s.list(a.payload.cursor)
      case 'codex.thread.read': {
        const { threadId, cursor } = a.payload
        if (!flags.queue || role === 'viewer' || cursor) return s.read(threadId, cursor)
        const own = (mid: string, queueId: string) => {
          const receipt = this.store.receipt(id, mid)
          const stored = receipt?.result?.result
          return (
            receipt?.type === 'codex.turn.start' + (scope ? '@' + scope : '') &&
            stored?.queued === true &&
            stored.threadId === threadId &&
            stored.queueId === queueId
          )
        }
        const page = await s.read(threadId, cursor)
        const queue = await s.queueSnapshot(threadId, own).catch(() => null)
        return { ...page, queue }
      }
      case 'codex.thread.start':
        return s.attach('start')
      case 'codex.thread.resume':
        return s.attach('resume', a.payload.threadId)
      case 'codex.thread.fork':
        return s.attach('fork', a.payload.threadId)
      case 'codex.turn.start':
        return s.submit(
          a.payload.threadId,
          a.payload.text,
          req.messageId,
          () => {
            return (
              this.runtimes.get(scope) === s &&
              this.store.role(id) === role &&
              relative(opts.cwd, realpathSync.native(opts.cwd)) === ''
            )
          },
          !!flags.queue && !!a.payload.queueIfBusy,
          { model: a.payload.model, effort: a.payload.effort },
        )
      case 'codex.turn.interrupt':
        return s.interrupt(a.payload.threadId, a.payload.turnId)
    }
  }
}
