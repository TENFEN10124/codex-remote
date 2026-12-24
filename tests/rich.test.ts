import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseMessage, website, localPath, imageMime } from '../packages/protocol/rich.ts'
import { chart } from '../apps/mobile/src/charts.ts'
import { itemView } from '../packages/codex-adapter/sessions.ts'
import { groupTurns } from '../apps/mobile/src/turns.ts'

test('消息排版保留表格、勾选、引用和代码，文件链接去重并兼容 Windows 路径', () => {
  const code = '[example](D:/Example Project/code.png)'
  const msg = parseMessage(
    [
      '# 交付',
      '',
      '> *提示* **重点** ~~删除~~',
      '',
      '- [x] 好的',
      '',
      '| 结果 | 数量 |',
      '| -- | --: |',
      '| [附件](<D:/Example Project/report.pdf>) | 1 |',
      '',
      '![图](D:/Example Project/image.png) [文档](<D:/Example Project/report.pdf>)',
      '',
      '```txt',
      code,
      '```',
    ].join('\n'),
  )
  assert.deepEqual(
    msg.tokens.filter((x) => x.type !== 'space').map((t) => t.type),
    ['heading', 'blockquote', 'list', 'table', 'paragraph', 'code'],
  )
  assert.deepEqual(
    msg.files.map((f) => f.name),
    ['report.pdf', 'image.png'],
  )
  assert.equal(msg.files[1].image, true)
  assert.equal((msg.tokens.at(-1) as { text: string }).text, code)
  assert.equal(parseMessage('[网址](https://example.com) [不允许](javascript:alert(1))').files.length, 0)
  assert.equal(website('https://example.com/page。'), 'https://example.com/page')
  assert.equal(localPath('file:///D:/Example%20Project/doc.txt#L2'), 'D:/Example Project/doc.txt')
  for (const path of [
    '../private.png',
    'a/%2e%2e/b',
    '//remote/share.png',
    'file://remote/share',
    'data:image/svg+xml',
    'javascript:alert(1)',
    '%00.png',
  ]) {
    assert.equal(website(path), undefined)
    assert.equal(localPath(path), undefined)
  }
})
test('简单图表解析与无法完整还原时的降级', () => {
  assert.deepEqual(chart('graph TD\nA[设计] --> B[实现] --> C[测试]'), {
    type: 'flow',
    steps: ['设计', '实现', '测试'],
  })
  assert.deepEqual(chart('xychart-beta\nx-axis [甲,乙]\nbar [5, -2]'), {
    type: 'bar',
    labels: ['甲', '乙'],
    values: [5, -2],
    title: '',
  })
  assert.equal(chart('xychart-beta\nline [2,3]')?.type, 'line')
  assert.equal(chart('pie title 汇总\n"测试" : 4\n"开发" : 6')?.type, 'pie')
  for (const code of [
    'pie\n"A":0',
    'xychart-beta\nbar [1]\nline [1]',
    'flowchart LR\nA-->B\nA-->C',
    'graph TD\nA-->B-->A',
  ])
    assert.equal(chart(code), undefined)
})
test('生成图片出现在正文，工具查看的图片在详情，不把原始编码塞进会话', () => {
  const raw = { type: 'imageGeneration', status: 'completed', id: 'a', result: 'a'.repeat(100000) }
  const view = itemView(raw)!
  assert(!JSON.stringify(view).includes(raw.result))
  const [turn] = groupTurns([
    { ...view, turnId: '1' },
    { ...itemView({ type: 'imageView', id: 'b', path: 'sample.png' }), turnId: '1' },
  ])
  assert.equal(turn.main[0].kind, 'imageGeneration')
  assert.equal(turn.details[0].kind, 'imageView')
  assert(!imageMime(Buffer.from('<svg/>')))
})
