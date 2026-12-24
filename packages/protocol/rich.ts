import { marked, Tokenizer, type Token, type Tokens } from 'marked'

export type Resource = { href: string; name: string; label: string; image: boolean }
export const picture = /\.(png|jpe?g|webp|gif)$/i
export const transferable =
  /\.(png|jpe?g|webp|gif|pdf|docx?|xlsx?|pptx?|csv|md|txt|zip|apk|mp4|mp3|wav|webm|mov|glb|blend|odt|ods|rtf)$/i

export function website(href: string) {
  if (!/^https?:\/\/[^/?#\s@\\]+(?:[/?#]|$)/i.test(href) || /[\x00-\x20\\<>"\x7f]/.test(href)) return
  return href.replace(/[。，、；！？）】》]+$/, '')
}
export function localPath(href: string) {
  let path: string
  try {
    path = decodeURIComponent(href.replace(/#L?\d+(?:C\d+)?(?:-L?\d+)?$/i, '')).replaceAll('\\', '/')
  } catch {
    return
  }
  path = path
    .replace(/^file:\/\/\//i, '/')
    .replace(/^\/([A-Za-z]:\/)/, '$1')
    .replace(/^\.\//, '')
  if (
    !path ||
    path.length > 1024 ||
    /[\x00-\x1f?#]/.test(path) ||
    path.startsWith('//') ||
    path.replace(/^[a-z]:\//i, '').includes(':') ||
    path.split('/').includes('..')
  )
    return
  return path
}
export function resource(href: string, label: string): Resource {
  const path = localPath(href) || href.replaceAll('\\', '/')
  const name = path.split('/').pop() || label || '文件'
  return { href, label: label || name, name, image: picture.test(name) }
}
export function parseMessage(source: string) {
  const files = new Map<string, Resource>()
  let tokens: Token[]
  try {
    tokens = marked.lexer(source, { gfm: true, breaks: true, tokenizer: new DesktopTokenizer() })
    let count = 0
    function visit(list: Token[], depth: number) {
      if (depth > 20) throw Error()
      for (const t of list) {
        if (++count > 3000) throw Error()
        if (t.type === 'image' || t.type === 'link') {
          const { href, text } = t as Tokens.Link
          if (
            !website(href) &&
            !href.startsWith('#') &&
            files.size < 16 &&
            (localPath(href) || /^sandbox:\//i.test(href)) &&
            !files.has(href)
          )
            files.set(href, resource(href, text))
        }
        if (t.type === 'list') visit(t.items, depth + 1)
        else if (t.type === 'table') {
          const table = t as Tokens.Table
          if (table.header.length * (table.rows.length + 1) > 800) throw Error()
          for (const row of [table.header, ...table.rows])
            for (const cell of row) visit(cell.tokens, depth + 1)
        } else if ('tokens' in t && t.tokens) visit(t.tokens, depth + 1)
      }
    }
    visit(tokens, 0)
  } catch {
    tokens = [{ type: 'text', raw: source, text: source }]
    files.clear()
  }
  return { tokens, files: [...files.values()] }
}

export function imageMime(data: Uint8Array) {
  const begins = (...p: number[]) => p.every((v, i) => data[i] === v)
  if (begins(137, 80, 78, 71, 13, 10, 26, 10)) return 'image/png'
  if (begins(255, 216, 255)) return 'image/jpeg'
  if (begins(71, 73, 70, 56) && [55, 57].includes(data[4]) && data[5] === 97) return 'image/gif'
  if (begins(82, 73, 70, 70) && String.fromCharCode(...data.slice(8, 12)) === 'WEBP') return 'image/webp'
}

// Codex may omit the angle brackets around paths with spaces. Only repair
// actual inline links, leaving literal examples and fenced code untouched.
class DesktopTokenizer extends Tokenizer {
  override link(src: string) {
    const token = super.link(src)
    if (token) return token
    const m = /^(!?\[[^\]\n]{0,300}\]\()((?:[a-z]:[\\/]|\.?\/)[^()\n<>"]{1,1024})\)/i.exec(src)
    if (!m || !m[2].includes(' ')) return
    const fixed = super.link(m[1] + '<' + m[2] + '>)')
    if (fixed) fixed.raw = m[0]
    return fixed
  }
}
