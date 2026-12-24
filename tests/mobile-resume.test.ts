import test from 'node:test'
import assert from 'node:assert/strict'
import { bookmark, bookmarkKey, parseBookmark, restoreTarget } from '../apps/mobile/src/resume.ts'

const id = 'abcdef0123456789abcdef01'
test('按电脑保存会话位置，改名或重排目录后按原工作区和会话标识恢复', () => {
  assert.notEqual(bookmarkKey('a'), bookmarkKey('b'))
  const saved = bookmark(id, '绘图 🎨', 'thread-1')
  assert.deepEqual(parseBookmark(JSON.stringify(saved)), saved)
  const spaces = [
    { id: '', name: '绘图 🎨' },
    { id, name: '设计' },
  ]
  assert.deepEqual(restoreTarget(saved, spaces), { workspace: id, thread: 'thread-1' })
  assert.equal(restoreTarget(saved, spaces.slice(0, 1)), undefined)
  assert.equal(restoreTarget(saved, undefined), undefined)
})
test('主目录可恢复，主动新建空对话与 CLI 单次任务均不自动读取历史', () => {
  assert.deepEqual(restoreTarget(bookmark('', '主目录', 'a')), { workspace: '', thread: 'a' })
  assert.equal(bookmark(id, '工作室').thread, '')
  assert.equal(bookmark(id, '工作室', 'cli').thread, '')
  assert.equal(Array.from(bookmark(id, '🌈'.repeat(150)).label).length, 100)
})
test('空记录、旧版本及异常记录不触发恢复，不持久化消息、标题、草稿或权限', () => {
  for (const raw of [
    null,
    undefined,
    '{',
    '[]',
    'null',
    '{}',
    JSON.stringify({ workspace: 'invalid', label: '', thread: 'b' }),
    JSON.stringify(bookmark(id, '', 't'.repeat(201))),
  ])
    assert.equal(parseBookmark(raw), undefined)
  const saved = bookmark(id, '设计', 't')
  assert.deepEqual(
    parseBookmark(
      JSON.stringify({ ...saved, title: '题目', draft: '草稿', role: 'operator', messages: ['内容'] }),
    ),
    saved,
  )
})
