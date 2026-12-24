export type Row = Record<string, any>
export type Group = { id: string; main: Row[]; details: Row[]; result?: Row }
export const names: Record<string, string> = {
  imageView: '查看图片',
  imageGeneration: '生成图片',
  commandExecution: '命令',
  fileChange: '文件变更',
  plan: '计划',
  mcpToolCall: '工具',
  dynamicToolCall: '工具',
  collabAgentToolCall: '协作',
  webSearch: '搜索',
  agentMessage: '进度',
}
export function groupTurns(rows: Row[]) {
  const turns = new Map<string, Group>()
  for (const row of rows) {
    const id = row.turnId || row.id
    if (!turns.has(id)) turns.set(id, { id, main: [], details: [] })
    const turn = turns.get(id)!
    if (row.kind === 'result') turn.result = row
    else if (
      row.kind === 'imageGeneration' ||
      row.kind === 'userMessage' ||
      (row.kind === 'agentMessage' && row.phase !== 'commentary')
    )
      turn.main.push(row)
    else turn.details.push(row)
  }
  for (const turn of turns.values()) {
    if (turn.main.some((i) => i.kind === 'agentMessage')) continue
    // Surface the most recent progress message until the final answer arrives.
    for (let j = turn.details.length - 1; j >= 0; j--) {
      if (turn.details[j].kind === 'agentMessage') {
        turn.main.push(...turn.details.splice(j, 1))
        break
      }
    }
  }
  return [...turns.values()]
}
export function describe(rows: Row[]) {
  const counts = new Map<string, number>()
  for (const row of rows) {
    const name = names[row.kind] || '操作'
    counts.set(name, (counts.get(name) || 0) + 1)
  }
  return [...counts].map(([label, n]) => label + ' ' + n).join(' · ')
}
export function blocks(text: string) {
  const list: { code: boolean; label: string; text: string }[] = []
  let code = false,
    label = '',
    lines: string[] = []
  function flush() {
    if (lines.length) list.push({ code, label, text: lines.join('\n').trimEnd() })
    lines = []
  }
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      flush()
      code = !code
      label = code ? line.trim().slice(3).trim().slice(0, 24) : ''
    } else lines.push(line)
  }
  flush()
  return list
}
