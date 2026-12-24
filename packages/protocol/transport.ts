import { encode, channel, frameSchema, key, proofSchema, prove, type Random } from '../crypto/index.ts'
import { checkEndpoint, type Route, type Status } from './index.ts'
type SocketLike = Pick<
  WebSocket,
  'send' | 'close' | 'readyState' | 'bufferedAmount' | 'onmessage' | 'onopen' | 'onclose' | 'onerror'
>
type Setup = {
  mode: Route
  endpoint: string
  seed: Uint8Array
  target: string
  random: Random
  createSocket: (url: string) => SocketLike
}

export class DirectClientTransport {
  opts: Setup
  private socket?: SocketLike
  private phase: Status = 'offline'
  private timer?: ReturnType<typeof setTimeout>
  private peers = new Map<string, ReturnType<typeof channel>>()
  private attempts = 0
  onMessage: (peer: string, msg: any) => void = () => {}
  onPeer: (id: string, up: boolean) => void = () => {}
  onStatus: (s: Status) => void = () => {}
  constructor(opts: Setup) {
    checkEndpoint(opts.mode, opts.endpoint)
    key.parse(opts.target)
    this.opts = opts
  }
  getStatus() {
    return this.phase
  }
  private update(s: Status) {
    this.phase = s
    this.onStatus(s)
  }
  disconnect() {
    clearTimeout(this.timer)
    const ws = this.socket
    this.socket = undefined
    ws?.close()
    for (const id of this.peers.keys()) this.onPeer(id, false)
    this.peers.clear()
    this.update('offline')
  }
  connect() {
    this.disconnect()
    this.update('connecting')
    const o = this.opts
    const ws = (this.socket = o.createSocket(checkEndpoint(o.mode, o.endpoint)))
    const ephemeral = o.random(32)
    const nonce = encode(o.random(32))
    let authenticated = false
    const heartbeat = () => {
      clearTimeout(this.timer)
      this.timer = setTimeout(
        () => {
          if (this.socket === ws) ws.close()
        },
        authenticated ? 45000 : 12000,
      )
    }
    heartbeat()
    ws.onopen = () => {
      if (this.socket === ws) ws.send(JSON.stringify({ type: 'direct.hello', v: 2, nonce, mode: o.mode }))
    }
    ws.onclose = () => {
      if (ws !== this.socket) return
      this.disconnect()
      this.update('waiting')
      this.timer = setTimeout(
        () => this.connect(),
        Math.min(20000, 600 * 2 ** Math.min(6, this.attempts++)) * (1 + Math.random() / 3),
      )
    }
    ws.onerror = () => ws.close()
    ws.onmessage = (e) => {
      if (ws !== this.socket) return
      try {
        const m = JSON.parse(String(e.data))
        if (!authenticated) {
          if (m.type !== 'direct.challenge' || m.v !== 2) throw Error()
          const peer = proofSchema.parse(m.proof)
          if (peer.id !== o.target || peer.target !== null || peer.nonce !== nonce) throw Error()
          const own = prove(o.seed, ephemeral, key.parse(m.nonce), o.target)
          const pipe = channel(ephemeral, own, peer)
          ws.send(JSON.stringify({ type: 'direct.auth', proof: own }))
          this.peers.set(peer.id, pipe)
          authenticated = true
          return
        }
        if (m.type === 'ping' && this.phase === 'online') {
          ws.send('{"type":"pong"}')
          heartbeat()
          return
        }
        const value = this.peers.get(o.target)!.open(frameSchema.parse(m))
        if (this.phase !== 'online') {
          if (value.type !== 'direct.ready' || value.mode !== o.mode) throw Error()
          this.attempts = 0
          this.update('online')
          heartbeat()
          this.onPeer(o.target, true)
        } else this.onMessage(o.target, value)
      } catch {
        this.disconnect()
        this.update('invalid')
      }
    }
  }
  send(id: string, msg: unknown) {
    const ws = this.socket
    const pipe = this.peers.get(id)
    if (!pipe || !ws || ws.readyState !== 1) return false
    if (ws.bufferedAmount > 3e6) {
      ws.close()
      return false
    }
    try {
      ws.send(JSON.stringify(pipe.seal(msg)))
      return true
    } catch {
      ws.close()
      return false
    }
  }
}
