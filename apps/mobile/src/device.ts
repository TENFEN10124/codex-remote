import { Platform } from 'react-native'
import { getRandomValues } from 'expo-crypto'
import * as Store from 'expo-secure-store'
import { encode, decode } from '../../../packages/crypto/index.ts'
import { download } from '../../../packages/protocol/file.ts'
import { savedDevice } from '../../../packages/protocol/index.ts'
import type { RemoteClient } from '../../../packages/protocol/client.ts'
export type Device = ReturnType<typeof savedDevice.parse>
export const random = (n: number) => getRandomValues(new Uint8Array(n))
const memory = new Map<string, string>()
export function load(k: string) {
  return Platform.OS === 'web' ? Promise.resolve(memory.get(k)) : Store.getItemAsync(k)
}
export function save(k: string, v: string) {
  if (Platform.OS === 'web') {
    memory.set(k, v)
    return Promise.resolve()
  }
  return Store.setItemAsync(k, v, { keychainAccessible: Store.WHEN_UNLOCKED_THIS_DEVICE_ONLY })
}
export async function local() {
  const seed = await load('identity')
  const bytes = seed ? decode(seed) : random(32)
  if (!seed) await save('identity', encode(bytes))
  const stored: unknown = JSON.parse((await load('directDevicesV2')) || '[]')
  const devices = Array.isArray(stored)
    ? stored.flatMap((item) => {
        const parsed = savedDevice.safeParse(item)
        return parsed.success ? [parsed.data] : []
      })
    : []
  return { bytes, devices }
}
export async function share(client: RemoteClient, ref: unknown) {
  if (Platform.OS === 'web') throw Error('请在手机应用中下载')
  const { bytes, name } = await download(
    async (handle) => (await client.call({ type: 'workspace.file.chunk', payload: { handle } })).data,
    ref,
  )
  await shareBytes(bytes, name)
}
export async function shareBytes(bytes: Uint8Array, name: string) {
  const { File, Paths } = await import('expo-file-system')
  const Sharing = await import('expo-sharing')
  const file = new File(Paths.cache, encode(random(9)) + '-' + name)
  try {
    file.create()
    await file.write(bytes)
    await Sharing.shareAsync(file.uri)
  } finally {
    if (file.exists) file.delete()
  }
}
