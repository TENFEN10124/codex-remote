import { createServer, type Server } from 'node:http'
import { networkInterfaces } from 'node:os'
import { randomBytes } from 'node:crypto'
import { WebSocketServer, WebSocket } from 'ws'
import { channel, encode, frameSchema, key, proofSchema, prove, type Proof } from '../crypto/index.ts'
import { checkEndpoint, privateIPv4, type Route } from './index.ts'

type Options = { seed: Uint8Array; host: string; port: number; tunnels?: string[] }
type Peer = { socket: WebSocket; pipe: ReturnType<typeof channel> }
export function localNetworks() {
  return Object.values(networkInterfaces())
    .flatMap((items) => items || [])
    .filter((i) => i.family === 'IPv4' && !i.internal && privateIPv4(i.address))
}
export function sameNetwork(source: string, host: string, mask: string) {
  if (host === '127.0.0.1') return source === host
  if (!privateIPv4(source) || !privateIPv4(host)) return false
  const ip = (x: string) => x.split('.').reduce((a, b) => (a << 8) | Number(b), 0)
  return (ip(source) & ip(mask)) === (ip(host) & ip(mask))
}
export class DirectAgentTransport {
  readonly opts: Options
  readonly mode: Route
  private paths = new Set(['/ws'])
  private mask: string
  private server?: Server
  private sockets?: WebSocketServer
  private peers = new Map<string, Peer>()
  private chunks = new Map<string, { data: string; owner: string; expires: number }>()
  private clean?: ReturnType<typeof setInterval>
  onPeer: (id: string, up: boolean) => void = () => {}
  onMessage: (id: string, message: unknown) => void = () => {}
  constructor(opts: Options) {
    this.opts = opts
    this.mode = opts.tunnels === undefined ? 'lan' : 'tunnel'
    if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) throw Error('端口无效')
    if (this.mode === 'tunnel') {
      if (opts.host !== '127.0.0.1') throw Error('隧道只允许转发至本机回环地址')
      if (!opts.tunnels?.length) throw Error('请指定隧道入口')
      for (const url of opts.tunnels) this.paths.add(new URL(checkEndpoint('tunnel', url)).pathname)
    }
    const nic = localNetworks().find((i) => i.address === opts.host)
    if (!nic && opts.host !== '127.0.0.1') throw Error('请选择本机的局域网 IPv4 地址')
    this.mask = nic?.netmask || '255.255.255.255'
  }
  get port() {
    const addr = this.server?.address()
    if (!addr || typeof addr === 'string') throw Error('直连端口尚未启动')
    return addr.port
  }
  get endpoint() {
    return this.opts.tunnels?.[0] ?? checkEndpoint('lan', 'ws://' + this.opts.host + ':' + this.port + '/ws')
  }
  async listen() {
    if (this.server) throw Error('已启动')
    const { host, port } = this.opts
    const permitted = (ip?: string) => !!ip && sameNetwork(ip, host, this.mask)
    const server = createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/healthz' && permitted(req.socket.remoteAddress)) {
        res
          .writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          .end('{"ok":true,"direct":true}')
      } else res.writeHead(404).end()
    })
    server.headersTimeout = 10000
    const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 750000 })
    let credits = 60,
      last = Date.now()
    server.on('upgrade', (req, socket, head) => {
      const now = Date.now()
      credits = Math.min(60, credits + (now - last) / 500)
      last = now
      if (
        !this.paths.has(req.url || '') ||
        !permitted(req.socket.remoteAddress) ||
        sockets.clients.size >= 32 ||
        credits < 1 ||
        (this.mode === 'lan' && (req.headers.forwarded || req.headers['x-forwarded-for']))
      ) {
        socket.destroy()
        return
      }
      credits--
      sockets.handleUpgrade(req, socket, head, (ws) => this.accept(ws))
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    this.server = server
    this.sockets = sockets
    this.clean = setInterval(() => {
      for (const [id, c] of this.chunks) if (c.expires <= Date.now()) this.chunks.delete(id)
    }, 10000)
  }
  async close() {
    clearInterval(this.clean)
    this.chunks.clear()
    for (const ws of this.sockets?.clients || []) ws.terminate()
    this.sockets?.close()
    const server = this.server
    this.server = undefined
    if (server)
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
  }
  putChunks(owner: string, data: string[]) {
    if (this.chunks.size + data.length > 512) throw Error('文件缓存已满')
    return data.map((chunk) => {
      const handle = encode(randomBytes(32))
      this.chunks.set(handle, { data: chunk, expires: Date.now() + 90000, owner })
      return handle
    })
  }
  takeChunk(owner: string, handle: string) {
    const entry = this.chunks.get(handle)
    if (!entry || entry.owner !== owner || entry.expires <= Date.now()) throw Error('文件已失效')
    this.chunks.delete(handle)
    return entry.data
  }
  revoke(id: string) {
    this.peers.get(id)?.socket.close(1000, 'Revoked')
    this.peers.delete(id)
    this.onPeer(id, false)
    for (const [handle, c] of this.chunks)
      if (c.owner === id || c.owner.startsWith(id + '@')) this.chunks.delete(handle)
  }
  send(id: string, message: unknown) {
    const peer = this.peers.get(id)
    if (!peer || peer.socket.readyState !== WebSocket.OPEN) return false
    try {
      if (peer.socket.bufferedAmount > 3e6) throw Error()
      peer.socket.send(JSON.stringify(peer.pipe.seal(message)))
      return true
    } catch {
      peer.socket.terminate()
      return false
    }
  }
  private accept(ws: WebSocket) {
    const nonce = encode(randomBytes(32)),
      ephemeral = randomBytes(32)
    let own: Proof | undefined,
      id: string | undefined,
      alive = true,
      start = Date.now(),
      count = 0,
      bytes = 0
    const timeout = setTimeout(() => ws.terminate(), 10000)
    const beat = setInterval(() => {
      if (!alive || ws.readyState !== WebSocket.OPEN) return ws.terminate()
      alive = false
      ws.send('{"type":"ping"}')
    }, 15000)
    ws.on('error', () => ws.terminate())
    ws.on('close', () => {
      clearTimeout(timeout)
      clearInterval(beat)
      if (id && this.peers.get(id)?.socket === ws) {
        this.peers.delete(id)
        this.onPeer(id, false)
      }
    })
    ws.on('message', (raw, binary) => {
      try {
        if (ws.readyState !== WebSocket.OPEN) return
        if (Date.now() - start >= 1000) {
          start = Date.now()
          count = bytes = 0
        }
        bytes += Buffer.byteLength(raw as Buffer)
        if (binary || ++count > 500 || bytes > 5e6 || (!id && bytes > 4096)) throw Error()
        const m = JSON.parse(raw.toString())
        if (!own) {
          if (m.type !== 'direct.hello' || m.v !== 2 || m.mode !== this.mode) throw Error()
          own = prove(this.opts.seed, ephemeral, key.parse(m.nonce), null)
          ws.send(JSON.stringify({ type: 'direct.challenge', v: 2, nonce, proof: own }))
          return
        }
        if (!id) {
          const peer = proofSchema.parse(m.proof)
          if (m.type !== 'direct.auth' || peer.nonce !== nonce || peer.target !== own.id) throw Error()
          const pipe = channel(ephemeral, own, peer)
          clearTimeout(timeout)
          id = peer.id
          const previous = this.peers.get(id)
          if (previous) {
            previous.socket.terminate()
            this.onPeer(id, false)
          }
          this.peers.set(id, { socket: ws, pipe })
          if (this.send(id, { type: 'direct.ready', mode: this.mode })) this.onPeer(id, true)
          return
        }
        const peer = this.peers.get(id)
        if (peer?.socket !== ws) throw Error()
        if (m.type === 'pong') {
          alive = true
          return
        }
        this.onMessage(id, peer.pipe.open(frameSchema.parse(m)))
      } catch {
        ws.close(1008, 'Invalid message')
      }
    })
  }
}
