import React from 'react'
import {
  View,
  Text,
  Pressable,
  TextInput,
  StyleSheet,
  Platform,
  Image,
  type TextInputProps,
} from 'react-native'
import { ScanLine, ClipboardPaste, type LucideIcon } from 'lucide-react-native'
import { palette as p, labels as l } from './hub.json'
export const ink = p.text,
  green = p.accent,
  sub = p.secondary,
  line = p.border,
  paper = p.canvas,
  red = p.removed
export const mono = Platform.OS === 'ios' ? 'Menlo' : 'monospace'
export const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: paper, width: '100%', maxWidth: 720, alignSelf: 'center' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    minHeight: 56,
    gap: 4,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  spread: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  page: { paddingHorizontal: 17, paddingTop: 12, paddingBottom: 24, gap: 16 },
  h1: { fontSize: 23, fontWeight: '600', letterSpacing: -0.5, color: ink },
  title: { fontSize: 16, fontWeight: '600', color: ink },
  label: { fontSize: 13, fontWeight: '500', color: green },
  p: { fontSize: 15, lineHeight: 23, color: ink },
  muted: { fontSize: 13, lineHeight: 20, color: sub },
  small: { fontSize: 12, color: sub },
  code: { fontFamily: mono, fontSize: 13, lineHeight: 20, color: ink },
  card: { padding: 16, gap: 12, borderRadius: 18, backgroundColor: p.panel },
  icon: { backgroundColor: p.input, borderRadius: 14, padding: 10, alignSelf: 'flex-start' },
  field: {
    color: ink,
    paddingHorizontal: 13,
    paddingVertical: 12,
    fontSize: 15,
    borderRadius: 14,
    backgroundColor: p.input,
    minHeight: 44,
  },
  pill: {
    borderRadius: 50,
    paddingHorizontal: 11,
    paddingVertical: 6,
    backgroundColor: p.input,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dot: { height: 7, width: 7, borderRadius: 7, backgroundColor: p.placeholder },
  entry: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    minHeight: 46,
    gap: 12,
    borderRadius: 13,
  },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: line, marginVertical: 8 },
  composer: {
    paddingHorizontal: 12,
    paddingBottom: 10,
    paddingTop: 3,
    borderRadius: 23,
    backgroundColor: p.input,
    borderWidth: 1,
    borderColor: '#404044',
    gap: 5,
  },
})
export function Tool({
  icon: Icon,
  label,
  action,
  disabled = false,
  color = ink,
  filled = false,
  size = 21,
}: {
  icon: LucideIcon
  label: string
  action: () => void
  disabled?: boolean
  color?: string
  filled?: boolean
  size?: number
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={action}
      style={({ pressed }) => ({
        width: 40,
        height: 40,
        borderRadius: 20,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: disabled ? 0.45 : pressed ? 0.65 : 1,
        backgroundColor: filled ? p.primary : pressed ? p.input : 'transparent',
      })}
    >
      <Icon size={size} color={filled ? 'white' : color} strokeWidth={1.8} />
    </Pressable>
  )
}
export function Button({
  title,
  icon: Icon,
  action,
  soft = false,
  danger = false,
  disabled = false,
}: {
  title: string
  icon?: LucideIcon
  action: () => void
  soft?: boolean
  danger?: boolean
  disabled?: boolean
}) {
  const color = danger ? red : soft ? ink : '#10151c'
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      disabled={disabled}
      onPress={action}
      style={({ pressed }) => [
        s.row,
        {
          paddingHorizontal: 15,
          minHeight: 44,
          justifyContent: 'center',
          borderRadius: 16,
          backgroundColor: danger ? '#402729' : soft ? p.input : p.accent,
          opacity: disabled ? 0.44 : pressed ? 0.7 : 1,
        },
      ]}
    >
      {Icon && <Icon size={18} color={color} />}
      <Text style={{ fontWeight: '600', color, fontSize: 15 }}>{title}</Text>
    </Pressable>
  )
}
export function Field(props: TextInputProps) {
  return (
    <TextInput
      placeholderTextColor={p.placeholder}
      keyboardAppearance="dark"
      selectionColor={p.accent}
      autoCapitalize="none"
      autoCorrect={false}
      {...props}
      style={[s.field, props.style]}
    />
  )
}
export function Brand() {
  return (
    <View style={[s.row, { alignSelf: 'center', gap: 11 }]}>
      <Image
        source={require('../assets/brand.png')}
        style={{ width: 48, height: 48, borderRadius: 12 }}
        accessible={false}
      />
      <Text style={{ fontSize: 26, color: ink, letterSpacing: -0.7, fontWeight: '400' }}>Codex Remote</Text>
    </View>
  )
}
export function Intro({ scan, paste }: { scan: () => void; paste: () => void }) {
  return (
    <View style={{ paddingTop: 40, paddingBottom: 12, gap: 14 }}>
      <Brand />
      <Text style={[s.muted, { textAlign: 'center', marginBottom: 20 }]}>
        局域网或自选隧道直连 · 端到端加密
      </Text>
      <Text style={s.p}>在电脑插件中点「启动并配对」，扫描二维码后在电脑上核对指纹。</Text>
      <Button title={l.scan} icon={ScanLine} action={scan} />
      <Button title="粘贴配对信息" icon={ClipboardPaste} soft action={paste} />
    </View>
  )
}
