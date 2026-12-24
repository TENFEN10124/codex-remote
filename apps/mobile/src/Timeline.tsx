import { palette } from './hub.json'
import React, { useMemo } from 'react'
import { Text, View } from 'react-native'
import { Check, CircleAlert } from 'lucide-react-native'
import { describe, groupTurns, names, type Group, type Row } from './turns'
import { s, green, ink, line, red } from './ui'

import { Fold } from './Fold'
import { RichMessage } from './RichMessage'
function Details({ rows, freeze }: { rows: Row[]; freeze: () => void }) {
  return (
    <Fold label={describe(rows)} freeze={freeze}>
      {rows.map((row, i) => (
        <View key={row.id || i} style={{ padding: 12, borderLeftWidth: 2, borderColor: line, gap: 6 }}>
          <Text style={[s.label, row.status === 'failed' && { color: red }]}>
            {names[row.kind] || '操作'}
            {row.status === 'failed' ? ' · 失败' : ''}
          </Text>
          {['agentMessage', 'imageView', 'plan'].includes(row.kind) ? (
            <RichMessage row={row} />
          ) : (
            <Text selectable style={s.code}>
              {row.text || '…'}
            </Text>
          )}
          {!!row.clipped && <Text style={s.small}>长输出已截断</Text>}
        </View>
      ))}
    </Fold>
  )
}
function Turn({ turn, freeze, latest }: { turn: Group; latest: boolean; freeze: () => void }) {
  const failed = turn.result?.text === '执行失败'
  const Icon = failed ? CircleAlert : Check
  return (
    <View style={{ gap: 12 }}>
      {turn.main.map((row, i) =>
        row.kind === 'userMessage' ? (
          <View
            key={row.id || i}
            style={{
              alignSelf: 'flex-end',
              maxWidth: '93%',
              backgroundColor: palette.input,
              borderRadius: 16,
              borderBottomRightRadius: 8,
              padding: 14,
            }}
          >
            <Text selectable style={[s.p, { fontSize: 16 }]}>
              {row.text}
            </Text>
            {!!row.clipped && <Text style={s.small}>长消息已截断</Text>}
          </View>
        ) : (
          <View key={row.id || i} style={{ gap: 8 }}>
            <Text style={[s.label, { color: ink }]}>
              {row.phase === 'commentary' ? 'Codex · 进度' : 'Codex'}
            </Text>
            <RichMessage row={row} latest={latest} />
            {!!row.clipped && <Text style={s.small}>长回复已截断</Text>}
          </View>
        ),
      )}
      {!!turn.details.length && <Details rows={turn.details} freeze={freeze} />}
      {turn.result && (
        <View style={[s.row, { gap: 4 }]}>
          <Icon color={failed ? red : green} size={13} />
          <Text style={[s.small, failed && { color: red }]}>{turn.result.text}</Text>
        </View>
      )}
    </View>
  )
}
export function Timeline({ rows, freeze }: { rows: Row[]; freeze: () => void }) {
  const groups = useMemo(() => groupTurns(rows), [rows])
  return (
    <View style={{ gap: 26 }}>
      {groups.map((turn, index) => (
        <Turn key={turn.id} latest={index === groups.length - 1} turn={turn} freeze={freeze} />
      ))}
    </View>
  )
}
