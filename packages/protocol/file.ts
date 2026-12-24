import { z } from 'zod'
import { decode, digest, fileCipher, key } from '../crypto/index.ts'
export async function download(read: (handle: string) => Promise<string>, value: unknown) {
  const item = z
    .object({
      name: z
        .string()
        .min(1)
        .max(240)
        .regex(/^[^./\\:][^/\\:]*$/),
      handles: z.array(key).min(1).max(64),
      size: z.number().int().min(0).max(4194304),
      digest: key,
      secret: key,
    })
    .parse(value)
  const file = new Uint8Array(item.size)
  let pos = 0
  for (const [i, handle] of item.handles.entries()) {
    const data = fileCipher(decode(item.secret), i, item.handles.length).decrypt(decode(await read(handle)))
    file.set(data, pos)
    pos += data.length
  }
  if (pos !== item.size || digest(file) !== item.digest) throw Error('文件校验失败')
  return { bytes: file, name: item.name }
}
