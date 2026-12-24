export type Chart =
  | { type: 'pie' | 'bar' | 'line'; title: string; labels: string[]; values: number[] }
  | { type: 'flow'; steps: string[] }
function clean(s: string) {
  return s.trim().replace(/^["']|["']$/g, '')
}
export function chart(source: string): Chart | undefined {
  const rows = source
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('%%'))
  const header = rows.shift() ?? ''
  if (/^pie\b/.test(header)) {
    let title = header.match(/title\s+(.+)$/)?.[1] ?? ''
    if (rows[0]?.startsWith('title ')) title = rows.shift()!.slice(6)
    const labels: string[] = [],
      values: number[] = []
    for (const row of rows) {
      const m = /^"([^"]+)"\s*:\s*(\d+(?:\.\d+)?)$/.exec(row)
      if (!m) return
      labels.push(m[1])
      values.push(Number(m[2]))
    }
    const total = values.reduce((a, b) => a + b, 0)
    if (total > 0 && Number.isFinite(total) && labels.length <= 16)
      return { type: 'pie', labels, values, title: clean(title) }
  } else if (/^xychart(?:-beta)?(?: horizontal)?$/.test(header)) {
    let title = '',
      labels: string[] = [],
      values: number[] = [],
      type: 'bar' | 'line' = 'bar'
    for (const row of rows) {
      const parts = /^(bar|line|x-axis)\s+(?:"[^"]*"\s*)?\[(.+)\]$/.exec(row)
      if (parts) {
        const list = parts[2].split(',').map(clean)
        if (parts[1] === 'x-axis') labels = list
        else {
          if (values.length || list.some((s) => !s)) return
          type = parts[1] as 'line' | 'bar'
          values = list.map(Number)
        }
      } else if (row.startsWith('title ')) title = clean(row.slice(6))
      else if (!row.startsWith('y-axis ')) return
    }
    if (!labels.length) labels = values.map((_, i) => String(i + 1))
    if (
      values.length &&
      values.length <= 32 &&
      values.length === labels.length &&
      values.every((v) => Number.isFinite(v) && Math.abs(v) < 1e15)
    )
      return { type, labels, values, title }
  } else if (/^(flowchart|graph)\s+(TD|TB|LR);?$/.test(header)) {
    const steps: string[] = [],
      ids: string[] = []
    for (const row of rows
      .join('\n')
      .split(/[;\n]/)
      .filter((s) => s.trim())) {
      const nodes = row.split('-->')
      if (nodes.length < 2) return
      for (const [i, node] of nodes.entries()) {
        const m = /^\s*([\w-]+)\s*(?:\[([^\]]+)\]|\(([^)]+)\))?\s*$/.exec(node)
        if (!m) return
        if (!i && ids.length) {
          if (m[1] !== ids.at(-1)) return
          continue
        }
        if (ids.includes(m[1])) return
        ids.push(m[1])
        steps.push(clean(m[2] || m[3] || m[1]))
      }
    }
    if (steps.length >= 2 && steps.length <= 20) return { type: 'flow', steps }
  }
}
