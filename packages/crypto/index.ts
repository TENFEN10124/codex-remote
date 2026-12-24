import { ed25519, x25519 } from '@noble/curves/ed25519.js'
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { base64urlnopad as b64 } from '@scure/base'
import { z } from 'zod'

export type Random = (length: number) => Uint8Array
export const encode = b64.encode,
  decode = b64.decode
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
export const key = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/)
  .refine((s) => {
    try {
      return encode(decode(s)) === s
    } catch {
      return false
    }
  })
export const identity = (seed: Uint8Array) => encode(ed25519.getPublicKey(seed))
export const fingerprint = (id: string) => encode(sha256(decode(id))).slice(0, 12)
export const proofSchema = z
  .object({
    id: key,
    target: key.nullable(),
    nonce: key,
    ephemeral: key,
    signature: z.string().length(86),
  })
  .strict()
export type Proof = z.infer<typeof proofSchema>
const transcript = (p: Omit<Proof, 'signature'>) =>
  bytes(['codex-remote/v1', p.id, p.target, p.nonce, p.ephemeral])
export function prove(seed: Uint8Array, privateKey: Uint8Array, nonce: string, target: string | null): Proof {
  const p = { id: identity(seed), target, nonce, ephemeral: encode(x25519.getPublicKey(privateKey)) }
  return { ...p, signature: encode(ed25519.sign(transcript(p), seed)) }
}
export function verify(p: Proof) {
  return ed25519.verify(decode(p.signature), transcript(p), decode(p.id), { zip215: false })
}
export const frameSchema = z
  .object({
    type: z.literal('frame'),
    from: key,
    to: key,
    seq: z.number().int().positive(),
    time: z.number().int(),
    body: z.string().min(22).max(740000),
  })
  .strict()
type Frame = z.infer<typeof frameSchema>
export function channel(privateKey: Uint8Array, me: Proof, peer: Proof) {
  if (
    !verify(peer) ||
    me.id === peer.id ||
    !((me.target === null && peer.target === me.id) || (peer.target === null && me.target === peer.id))
  )
    throw Error('对端签名或目标无效')
  const shared = x25519.getSharedSecret(privateKey, decode(peer.ephemeral))
  const derive = (a: Proof, b: Proof) =>
    hkdf(
      sha256,
      shared,
      sha256(bytes([a.signature, b.signature])),
      bytes(['remote-message-v1', a.id, b.id]),
      32,
    )
  const tx = derive(me, peer),
    rx = derive(peer, me)
  shared.fill(0)
  let outSeq = 0,
    inSeq = 0
  function cipher(k: Uint8Array, h: Omit<Frame, 'body'>) {
    const nonce = new Uint8Array(24)
    new DataView(nonce.buffer).setBigUint64(16, BigInt(h.seq))
    return xchacha20poly1305(k, nonce, bytes([1, h.from, h.to, h.seq, h.time]))
  }
  return {
    seal(data: unknown): Frame {
      const plain = bytes(data)
      if (plain.length > 550000) throw Error('消息过长')
      const h = { type: 'frame' as const, from: me.id, to: peer.id, seq: ++outSeq, time: Date.now() }
      return { ...h, body: encode(cipher(tx, h).encrypt(plain)) }
    },
    open(f: Frame) {
      if (
        f.from !== peer.id ||
        f.to !== me.id ||
        f.seq !== inSeq + 1 ||
        Math.abs(Date.now() - f.time) > 120000
      )
        throw Error('消息顺序或时间错误')
      const msg = JSON.parse(new TextDecoder().decode(cipher(rx, f).decrypt(decode(f.body))))
      inSeq = f.seq
      return msg
    },
  }
}
export function fileCipher(secret: Uint8Array, index: number, count: number) {
  const nonce = new Uint8Array(24)
  new DataView(nonce.buffer).setUint32(20, index)
  return xchacha20poly1305(secret, nonce, bytes(['remote-file-v1', index, count]))
}
export const digest = (bytes: Uint8Array) => encode(sha256(bytes))
