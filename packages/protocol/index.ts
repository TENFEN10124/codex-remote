import { z } from 'zod'
import { key } from '../crypto/index.ts'

export const route = z.enum(['lan', 'tunnel'])
export type Route = z.infer<typeof route>
export function privateIPv4(host: string) {
  const parts = host.split('.')
  if (parts.length !== 4 || parts.some((n) => !/^(0|[1-9]\d{0,2})$/.test(n) || Number(n) > 255)) return false
  const [a, b] = parts.map(Number)
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

// Keep address parsing identical in Node, Hermes and the browser.
export function checkEndpoint(mode: Route, input: string) {
  const match = /^(ws|wss):\/\/([a-zA-Z0-9.-]+)(?::([1-9]\d{0,4}))?(\/[a-zA-Z0-9._~/-]+)$/.exec(input)
  if (!match || input.length > 256 || match[0] !== input || Number(match[3]) > 65535)
    throw Error('直连地址无效，请检查域名、端口和路径')
  const [, scheme, host, port, path] = match
  if (
    mode === 'lan' &&
    scheme === 'ws' &&
    port &&
    path === '/ws' &&
    (privateIPv4(host) || host === '127.0.0.1')
  )
    return input
  if (
    mode === 'tunnel' &&
    scheme === 'wss' &&
    host.length <= 253 &&
    /\.[a-zA-Z][a-zA-Z0-9-]*$/.test(host) &&
    !/\.(local|localhost|lan|internal)$/i.test(host) &&
    host.split('.').every((p) => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(p)) &&
    !path.includes('//') &&
    !path.split('/').some((p) => p === '.' || p === '..') &&
    path !== '/healthz'
  )
    return input
  throw Error('请选择局域网私有 IPv4 地址或穿透隧道的 WSS 域名')
}
export function tunnelEndpoint(input: string) {
  const match = /^(?:https|wss):\/\/([^/]+)(\/.*)?$/i.exec(input.trim())
  if (!match) throw Error('请输入自己的 HTTPS 或 WSS 隧道地址')
  const [, authority, path] = match
  return checkEndpoint(
    'tunnel',
    'wss://' + authority.toLowerCase().replace(/:443$/, '') + (!path || path === '/' ? '/ws' : path),
  )
}
const endpointFields = { mode: route, endpoint: z.string().max(256), agent: key }
function validRoute(x: { mode: Route; endpoint: string }) {
  try {
    checkEndpoint(x.mode, x.endpoint)
    return true
  } catch {
    return false
  }
}
export const savedDevice = z
  .object({ ...endpointFields, name: z.string() })
  .strict()
  .refine(validRoute)
export const invitation = z
  .object({ v: z.literal(2), ...endpointFields, token: key, expires: z.number().int() })
  .strict()
  .refine(validRoute)
export type Invitation = z.infer<typeof invitation>
const id = z.string().min(1).max(200)
const thread = { threadId: id }
const text = z.string().trim().min(1).max(16000)
const op = <T extends string, P extends z.ZodRawShape>(type: T, payload: P) =>
  z.object({ type: z.literal(type), payload: z.object(payload).strict() }).strict()
export const request = z
  .object({
    version: z.literal(1),
    workspaceId: z
      .string()
      .regex(/^[a-f0-9]{24}$/)
      .optional(),
    messageId: z.string().regex(/^[\w-]{16,80}$/),
    action: z.discriminatedUnion('type', [
      op('pairing.request', { token: key }),
      op('system.sync', { epoch: z.string().max(80), cursor: z.number().int().nonnegative() }),
      op('codex.thread.list', { cursor: z.string().max(2048).optional() }),
      op('codex.thread.start', {}),
      op('codex.thread.read', { ...thread, cursor: z.string().max(2048).optional() }),
      op('codex.thread.resume', thread),
      op('codex.thread.fork', thread),
      op('codex.model.list', {}),
      op('codex.turn.start', {
        ...thread,
        text,
        model: id.optional(),
        effort: z.string().min(1).max(40).optional(),
        queueIfBusy: z.boolean().optional(),
      }),
      op('codex.turn.interrupt', { ...thread, turnId: id }),
      op('workspace.attachment.get', { ...thread, handle: key }),
      op('workspace.file.get', { path: z.string().min(1).max(240) }),
      op('codex.cli.run', { text }),
      op('system.receipt', { key: id }),
      op('workspace.file.chunk', { handle: key }),
    ]),
  })
  .strict()
export type Request = z.infer<typeof request>
export type Action = Request['action']
export type Role = 'viewer' | 'operator' | 'reviewer' | 'admin'
export type EventData = { type: string; payload: Record<string, any> }
export type RemoteEvent = EventData & { cursor: number }
export type Status = 'connecting' | 'offline' | 'online' | 'waiting' | 'invalid'
