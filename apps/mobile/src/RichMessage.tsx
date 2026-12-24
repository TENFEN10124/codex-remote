import React, { useMemo, useState, useContext } from 'react'
import {
  Text,
  View,
  Modal,
  ScrollView,
  Pressable,
  Linking,
  Platform,
  Alert,
  type TextStyle,
} from 'react-native'
import { Files, CheckSquare, Square } from 'lucide-react-native'
import type { Token, Tokens } from 'marked'
import { parseMessage, website } from '../../../packages/protocol/rich.ts'
import { palette as p } from './hub.json'
import { ink, sub, green, line, s, mono } from './ui'
import { Delivery, ThreadContext, type Attachment } from './Delivery'
import { Fold } from './Fold'
import { chart } from './charts'
import { ChartView } from './ChartView'
import type { Row } from './turns'

function visit(url: string) {
  const open = () => void Linking.openURL(url).catch(() => Alert.alert('无法打开链接', url))
  if (Platform.OS === 'web') open()
  else
    Alert.alert('在浏览器打开？', url, [
      { text: '取消', style: 'cancel' },
      { text: '打开', onPress: open },
    ])
}
const prose: TextStyle = { fontSize: 16, lineHeight: 26, color: ink }
type Tap = ((href: string) => void) & { allows?: (href: string) => boolean }
function inline(tokens: Token[], tap: Tap): React.ReactNode {
  return tokens.map((t, i) => {
    const children = 'tokens' in t && t.tokens ? inline(t.tokens ?? [], tap) : 'text' in t ? t.text : t.raw
    switch (t.type) {
      case 'strong':
        return (
          <Text key={i} style={{ fontWeight: '700' }}>
            {children}
          </Text>
        )
      case 'em':
        return (
          <Text key={i} style={{ fontStyle: 'italic' }}>
            {children}
          </Text>
        )
      case 'del':
        return (
          <Text key={i} style={{ textDecorationLine: 'line-through', color: sub }}>
            {children}
          </Text>
        )
      case 'codespan':
        return (
          <Text
            key={i}
            style={{ fontFamily: mono, fontSize: 14, color: '#b7d5ff', backgroundColor: p.input }}
          >
            {' ' + t.text + ' '}
          </Text>
        )
      case 'br':
        return '\n'
      case 'html':
        return /^<br\s*\/?>$/i.test(t.raw) ? '\n' : t.raw
      case 'link':
      case 'image': {
        const url = website(t.href)
        const label = t.text ? children : url || '图片'
        const local = tap.allows?.(t.href)
        if (!url && !local) return <Text key={i}>{label}</Text>
        const raw = t.href === t.text && url && url !== t.text
        return (
          <React.Fragment key={i}>
            <Text
              accessibilityRole="link"
              onPress={() => (url ? visit(url) : tap(t.href))}
              style={{ color: green, textDecorationLine: 'underline' }}
            >
              {raw ? url : label}
            </Text>
            {raw && t.text.slice(url!.length)}
          </React.Fragment>
        )
      }
      case 'checkbox':
        return null
      default:
        return children
    }
  })
}
function Grid({ table, tap }: { table: Tokens.Table; tap: Tap }) {
  const [expanded, toggle] = useState(false)
  const rows = [table.header, ...table.rows]
  const [space, resize] = useState(0)
  const { freeze } = useContext(ThreadContext)
  const widths = table.header.map((_, i) =>
    Math.max(
      82,
      Math.min(202, Math.max(...rows.map((r) => r[i].text.replace(/[^\x00-\x7f]/g, 'aa').length)) * 7 + 24),
    ),
  )
  const width = widths.reduce((a, b) => a + b, 0)
  const spare = Math.max(0, space - width - 2) / widths.length
  return (
    <View style={{ gap: 6 }} onLayout={(e) => resize(e.nativeEvent.layout.width)}>
      <View style={{ borderWidth: 1, borderColor: line, borderRadius: 12, overflow: 'hidden' }}>
        <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator onScrollBeginDrag={freeze}>
          <View>
            {rows.slice(0, expanded ? rows.length : 11).map((cells, i) => (
              <View
                key={i}
                style={{
                  flexDirection: 'row',
                  backgroundColor: i === 0 ? p.input : i % 2 ? p.canvas : p.chip,
                  borderTopColor: line,
                  borderTopWidth: i ? 1 : 0,
                }}
              >
                {cells.map((cell, j) => (
                  <View
                    key={j}
                    style={{
                      width: widths[j] + spare,
                      borderLeftWidth: j ? 1 : 0,
                      borderColor: line,
                      paddingHorizontal: 10,
                      paddingVertical: 10,
                      justifyContent: 'center',
                    }}
                  >
                    <Text
                      selectable
                      style={{
                        color: i ? ink : '#f8f8ff',
                        fontSize: 14,
                        lineHeight: 21,
                        fontWeight: i ? '400' : '700',
                        textAlign: cell.align || 'left',
                      }}
                    >
                      {inline(cell.tokens, tap)}
                    </Text>
                  </View>
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
      </View>
      {((!!space && width > space) || rows.length > 11) && (
        <View style={s.spread}>
          <Text style={s.small}>{width > space ? '左右滑动查看完整表格' : ''}</Text>
          {rows.length > 11 && (
            <Pressable
              accessibilityRole="button"
              style={{ padding: 8 }}
              onPress={() => {
                freeze()
                toggle(!expanded)
              }}
            >
              <Text style={s.label}>{expanded ? '收起' : '查看全部 ' + table.rows.length + ' 行'}</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  )
}
function Blocks({ tokens, tap }: { tokens: Token[]; tap: Tap }) {
  const { freeze } = useContext(ThreadContext)
  return (
    <View style={{ gap: 11 }}>
      {tokens.map((t, i) => {
        switch (t.type) {
          case 'space':
          case 'def':
          case 'checkbox':
            return null
          case 'heading':
            return (
              <Text
                selectable
                accessibilityRole="header"
                style={{
                  color: '#fafaff',
                  lineHeight: 29,
                  fontSize: t.depth === 1 ? 21 : t.depth === 2 ? 19 : 17,
                  fontWeight: '700',
                  marginTop: i ? 5 : 0,
                }}
                key={i}
              >
                {inline(t.tokens ?? [], tap)}
              </Text>
            )
          case 'hr':
            return <View key={i} style={s.divider} />
          case 'blockquote':
            return (
              <View
                key={i}
                style={{
                  backgroundColor: '#1c2532',
                  paddingHorizontal: 13,
                  paddingVertical: 10,
                  borderLeftColor: green,
                  borderLeftWidth: 3,
                  borderRadius: 6,
                }}
              >
                <Blocks tokens={t.tokens ?? []} tap={tap} />
              </View>
            )
          case 'list':
            return (
              <View key={i} style={{ gap: 7 }}>
                {(t as Tokens.List).items.map((item, j) => {
                  const Box = item.checked ? CheckSquare : Square
                  return (
                    <View key={j} style={{ flexDirection: 'row', gap: 8 }}>
                      {item.task ? (
                        <Box style={{ marginTop: 5 }} size={16} color={item.checked ? p.added : sub} />
                      ) : (
                        <Text
                          style={{
                            color: sub,
                            lineHeight: 26,
                            fontWeight: '600',
                            minWidth: 14,
                            textAlign: 'center',
                          }}
                        >
                          {t.ordered ? Number(t.start) + j + '.' : '•'}
                        </Text>
                      )}
                      <View style={{ flex: 1 }}>
                        <Blocks tokens={item.tokens} tap={tap} />
                      </View>
                    </View>
                  )
                })}
              </View>
            )
          case 'table':
            return <Grid key={i} table={t as Tokens.Table} tap={tap} />
          case 'code': {
            const lang = (t.lang || '').trim().slice(0, 30)
            const diagram = lang.toLowerCase() === 'mermaid'
            const data = diagram ? chart(t.text) : undefined
            return (
              <View key={i} style={{ gap: 6 }}>
                {data && <ChartView data={data} />}
                {diagram && !data && <Text style={s.muted}>此图表暂不支持预览，可以展开查看源文。</Text>}
                <Fold
                  code
                  freeze={freeze}
                  label={(diagram ? '图表源码' : lang || '代码') + ' · ' + t.text.split('\n').length + ' 行'}
                >
                  <Text
                    selectable
                    style={[s.code, { padding: 12, backgroundColor: p.panel, borderRadius: 10 }]}
                  >
                    {t.text}
                  </Text>
                </Fold>
              </View>
            )
          }
          default:
            return (
              <Text key={i} selectable style={prose}>
                {'tokens' in t && t.tokens ? inline(t.tokens ?? [], tap) : 'text' in t ? t.text : t.raw}
              </Text>
            )
        }
      })}
    </View>
  )
}
export function RichMessage({ row, latest = false }: { row: Row; latest?: boolean }) {
  const { freeze } = useContext(ThreadContext)
  const [chosen, select] = useState('')
  const image = row.kind === 'imageGeneration' || row.kind === 'imageView'
  const { tokens, files } = useMemo(
    () =>
      image
        ? { tokens: [], files: [{ href: row.text, name: row.text, label: row.text, image: true }] }
        : parseMessage(row.text || '…'),
    [image, row.text],
  )
  const attachments: Attachment[] = files.map((file, i) => ({
    file,
    handle: row.attachments?.[i],
    auto: latest && i < 2 && file.image,
  }))
  const selected = attachments.find((a) => a.file.href === chosen)
  const tap: Tap = (href: string) => {
    freeze()
    select(href)
  }
  tap.allows = (href) => files.some((f) => f.href === href)
  return (
    <View style={{ gap: 10 }}>
      {!!tokens.length && <Blocks tokens={tokens} tap={tap} />}
      {!!files.length && (
        <View style={{ gap: 8 }}>
          {!image && (
            <View style={[s.row, { gap: 6 }]}>
              <Files size={15} color={sub} />
              <Text style={s.muted}>相关文件 · {files.length}</Text>
            </View>
          )}
          {attachments.map((a) => (
            <Delivery key={a.file.href} {...a} />
          ))}
        </View>
      )}
      {!!selected && (
        <Modal transparent visible animationType="fade" onRequestClose={() => select('')}>
          <View style={{ flex: 1, justifyContent: 'center', padding: 20, backgroundColor: '#000b' }}>
            <Pressable
              accessibilityLabel="关闭文件信息"
              style={{ position: 'absolute', inset: 0 }}
              onPress={() => select('')}
            />
            <View style={s.card}>
              <View style={s.spread}>
                <Text style={[s.title, { flex: 1 }]}>{selected.file.label}</Text>
                <Pressable accessibilityRole="button" style={{ padding: 9 }} onPress={() => select('')}>
                  <Text style={s.label}>关闭</Text>
                </Pressable>
              </View>
              <Delivery {...selected} auto={selected.file.image} />
              <Text selectable style={s.muted}>
                {selected.file.href}
              </Text>
            </View>
          </View>
        </Modal>
      )}
    </View>
  )
}
