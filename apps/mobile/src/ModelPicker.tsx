import React, { useState } from 'react'
import { Modal, Pressable, ScrollView, Text, View, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Check, X, RefreshCw } from 'lucide-react-native'
import { s, Tool, Button, green, ink, paper, sub } from './ui'
import { palette as p } from './hub.json'

export type Choice = {
  model: string
  name: string
  efforts: string[]
  defaultEffort?: string
  isDefault: boolean
}
export type Selection = { model?: string; effort?: string }
const labels: Record<string, string> = {
  none: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最大',
  ultra: 'Ultra',
  persistent: '持续',
}
export const intensity = (value?: string) => (value ? (labels[value] ?? value) : '默认')
export function ModelPicker({
  models,
  value,
  close,
  apply,
  refresh,
  loading,
  error,
}: {
  models: Choice[]
  value: Selection
  close: () => void
  apply: (v: Selection) => void
  refresh: () => void
  loading: boolean
  error: string
}) {
  const [draft, set] = useState(value)
  const item = models.find((m) => m.model === draft.model)
  const valid = !draft.model || (!!item && (!draft.effort || item.efforts.includes(draft.effort)))
  const insets = useSafeAreaInsets()
  function option(name: string, selected: boolean, action: () => void, key: string) {
    return (
      <Pressable
        key={key}
        accessibilityRole="radio"
        accessibilityState={{ checked: selected }}
        onPress={action}
        style={[s.entry, { backgroundColor: selected ? p.input : 'transparent' }]}
      >
        <Text style={[s.p, { flex: 1, color: selected ? green : ink }]}>{name}</Text>
        {selected && <Check size={19} color={green} />}
      </Pressable>
    )
  }
  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: '#0008' }}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="关闭模型选择" onPress={close} />
        <View
          style={{
            width: '100%',
            maxWidth: 720,
            alignSelf: 'center',
            backgroundColor: paper,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            maxHeight: '88%',
            gap: 12,
            padding: 18,
            paddingBottom: Math.max(18, insets.bottom),
          }}
        >
          <View style={s.spread}>
            <Text style={[s.title, { flex: 1 }]}>模型与思考强度</Text>
            <Tool icon={RefreshCw} label="刷新模型" action={refresh} disabled={loading} />
            <Tool icon={X} label="关闭" action={close} />
          </View>
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 3 }}>
            {option('沿用会话设置', !draft.model, () => set({}), '')}
            {models.map((m) =>
              option(
                m.name,
                m.model === draft.model,
                () => set({ model: m.model, effort: m.defaultEffort }),
                m.model,
              ),
            )}
            {!!(loading || error || !models.length) && (
              <Text style={s.muted}>
                {loading ? '正在读取电脑上的模型…' : error || '电脑未返回可选模型。'}
              </Text>
            )}
          </ScrollView>
          <Text style={s.title}>思考强度</Text>
          {item?.efforts.length ? (
            <View style={[s.row, { flexWrap: 'wrap', gap: 8 }]}>
              {item.efforts.map((e) => {
                const chosen = draft.effort === e
                return (
                  <Pressable
                    key={e}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: chosen }}
                    onPress={() => set({ ...draft, effort: e })}
                    style={[
                      s.pill,
                      { minHeight: 40, paddingHorizontal: 15, backgroundColor: chosen ? green : p.input },
                    ]}
                  >
                    <Text style={{ color: chosen ? paper : ink, fontWeight: '600' }}>{intensity(e)}</Text>
                  </Pressable>
                )
              })}
            </View>
          ) : (
            <Text style={{ color: sub }}>
              {item ? '此模型未提供强度选项。' : '选择模型后可调整其支持的强度。'}
            </Text>
          )}
          <Text style={s.muted}>
            {valid
              ? '选择用于当前工作区接下来发送的消息。原会话排队沿用电脑设置。'
              : '选项已失效，请重新选择。'}
          </Text>
          <Button title="应用" disabled={!valid} action={() => apply(draft)} />
        </View>
      </View>
    </Modal>
  )
}
