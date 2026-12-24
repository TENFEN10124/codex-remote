import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createServer } from 'node:tls'
import { connect } from 'node:net'
import { randomBytes } from 'node:crypto'
import { get } from 'node:https'
import { WebSocket as NativeWs } from 'ws'
import { DirectAgentTransport } from '../packages/protocol/direct.ts'
import { DirectClientTransport } from '../packages/protocol/transport.ts'
import { identity } from '../packages/crypto/index.ts'

function openssl() {
  if (spawnSync('openssl', ['version']).status === 0) return 'openssl'
  if (process.platform === 'win32') {
    const git = spawnSync('where.exe', ['git.exe'], { encoding: 'utf8' }).stdout?.split(/\r?\n/)[0]
    if (git) {
      const exe = join(dirname(git), '../usr/bin/openssl.exe')
      if (existsSync(exe)) return exe
    }
  }
}
const exe = openssl()
test(
  'TLS 1.3 本机代理，验证 HTTPS 健康检查与 WSS 双端加密通信',
  { timeout: 10000, skip: !exe },
  async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'remote-tls-'))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    execFileSync(
      exe!,
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:P-256',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=IP:127.0.0.1,DNS:tunnel.example',
        '-keyout',
        'key.pem',
        '-out',
        'cert.pem',
      ],
      { cwd, stdio: 'pipe' },
    )
    const ca = readFileSync(join(cwd, 'cert.pem'))
    let port: number
    const edge = createServer(
      { key: readFileSync(join(cwd, 'key.pem')), cert: ca, minVersion: 'TLSv1.3' },
      (s) => {
        const upstream = connect(port, '127.0.0.1')
        upstream.on('error', () => s.destroy())
        s.on('error', () => upstream.destroy())
        s.pipe(upstream).pipe(s)
      },
    )
    edge.listen(0, '127.0.0.1')
    await once(edge, 'listening')
    const address = edge.address()
    assert(address && typeof address === 'object')
    const host = '127.0.0.1:' + address.port
    const tlsOptions = { ca, servername: 'tunnel.example' }
    const opts = {
      mode: 'tunnel' as const,
      endpoint: 'wss://tunnel.example:' + address.port + '/Tunnel-1/remote',
      random: randomBytes,
      createSocket: (url: string) =>
        new NativeWs(url.replace('tunnel.example', '127.0.0.1'), tlsOptions) as unknown as WebSocket,
    }
    const hostSeed = randomBytes(32)
    const agent = new DirectAgentTransport({
      host: '127.0.0.1',
      port: 0,
      seed: hostSeed,
      tunnels: [opts.endpoint],
    })
    await agent.listen()
    port = agent.port
    const client = new DirectClientTransport({ ...opts, seed: randomBytes(32), target: identity(hostSeed) })
    t.after(async () => {
      client.disconnect()
      edge.close()
      await agent.close()
    })
    const [health] = await once(get('https://' + host + '/healthz', { ca, agent: false }), 'response')
    health.resume()
    assert.equal(health.statusCode, 200)
    const received = new Promise((resolve) => {
      client.onMessage = (_, m) => resolve(m)
    })
    agent.onMessage = (peer, m) => agent.send(peer, { ack: (m as { check: string }).check })
    client.onPeer = (peer, up) => {
      if (up) client.send(peer, { check: 'local' })
    }
    client.connect()
    assert.deepEqual(await received, { ack: 'local' })
  },
)
