import { request, type Action, type RemoteEvent, type Status } from './index.ts'
import { encode } from '../crypto/index.ts'
import { DirectClientTransport } from './transport.ts'

type Data = Record<string, any>
export class ThreadInUseError extends Error {}
export class RemoteClient {
  transport: DirectClientTransport
  agent: string
  workspaceId?: string
  epoch = ''
  cursor = 0
  pending = new Map<
    string,
    { resolve: (r: Data) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  onEvent: (e: RemoteEvent) => void = () => {}
  onSync: (state: Data) => void = () => {}
  onPair: () => void = () => {}
  onStatus: (status: Status) => void = () => {}
  onError: (s: string) => void = () => {}
  onRevoked: () => void = () => {}
  token?: string
  constructor(transport: DirectClientTransport, token?: string) {
    this.transport = transport
    this.token = token
    this.agent = transport.opts.target
    transport.onStatus = (s) => {
      if (s !== 'online') {
        for (const job of this.pending.values()) {
          clearTimeout(job.timer)
          job.reject(Error('连接中断，请核对会话记录'))
        }
        this.pending.clear()
      }
      this.onStatus(s)
    }
    transport.onPeer = (_, up) => {
      if (up) {
        if (this.token)
          void this.call({ type: 'pairing.request', payload: { token: this.token } }).catch((e) =>
            this.onError(e.message),
          )
        else void this.sync()
      }
    }
    transport.onMessage = (_, msg) => {
      if (msg.type === 'system.ack') {
        const job = this.pending.get(msg.ackId)
        if (!job) return
        clearTimeout(job.timer)
        this.pending.delete(msg.ackId)
        if (msg.error && msg.errorCode === 'THREAD_IN_USE') job.reject(new ThreadInUseError(msg.error))
        else if (msg.error) job.reject(Error(msg.error))
        else job.resolve(msg.result)
      } else if (msg.type === 'pairing.confirm') {
        this.token = undefined
        this.onPair()
        void this.sync()
      } else if (msg.type === 'device.role') {
        void this.sync()
      } else if (msg.type === 'device.revoked') {
        transport.disconnect()
        this.onRevoked()
      } else if (msg.type === 'event') {
        if (msg.epoch !== this.epoch || msg.event.cursor > this.cursor + 1) {
          void this.sync()
          return
        }
        if (this.apply(msg.event) && ['system.offline', 'system.ready'].includes(msg.event.type))
          void this.sync()
      }
    }
  }
  apply(e: RemoteEvent) {
    if (e.cursor <= this.cursor) return false
    this.cursor = e.cursor
    this.onEvent(e)
    return true
  }
  async sync() {
    try {
      const r = await this.call({ type: 'system.sync', payload: { epoch: this.epoch, cursor: this.cursor } })
      if (r.epoch !== this.epoch) {
        this.epoch = r.epoch
        this.cursor = 0
      }
      for (const e of r.events) this.apply(e)
      this.cursor = Math.max(r.cursor, this.cursor)
      this.onSync(r)
    } catch (e) {
      this.onError((e as Error).message)
    }
  }
  nextId() {
    return encode(this.transport.opts.random(18))
  }
  call(action: Action, messageId = this.nextId()): Promise<Data> {
    const workspaceId =
      action.type.startsWith('system.') || action.type === 'pairing.request' ? undefined : this.workspaceId
    const msg = request.safeParse({ version: 1, messageId, action, ...(workspaceId ? { workspaceId } : {}) })
    if (!msg.success) return Promise.reject(Error('请检查输入格式或长度'))
    if (this.pending.has(messageId)) return Promise.reject(Error('请求进行中'))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.pending.delete(messageId)
          reject(Error('未收到回执，请核对任务记录'))
        },
        action.type === 'workspace.file.get' ? 95000 : 35000,
      )
      this.pending.set(messageId, { timer, resolve, reject })
      if (!this.transport.send(this.agent, msg.data)) {
        this.pending.delete(messageId)
        clearTimeout(timer)
        reject(Error('电脑未连接'))
      }
    })
  }
}
