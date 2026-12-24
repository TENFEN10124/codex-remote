import { useSafeAreaInsets } from 'react-native-safe-area-context'
import React, { useState } from 'react'
import {
  Modal,
  Pressable,
  ScrollView,
  Text,
  View,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
} from 'react-native'
import {
  Check,
  ChevronDown,
  Folder,
  MessageSquare,
  Monitor,
  Pin,
  PinOff,
  RefreshCw,
  Settings2,
  SquarePen,
  Terminal,
  X,
  type LucideIcon,
} from 'lucide-react-native'
import { s, Button, Field, Tool, paper, ink, sub, green, line } from './ui'
import { labels as l, palette as p } from './hub.json'
type Data = Record<string, any>
export type Panel = 'sessions' | 'spaces' | 'tools' | ''
type Props = {
  panel: Panel
  show: (panel: Panel) => void
  navigate: (n: number) => void
  ready: boolean
  available: boolean
  busy: boolean
  info?: Data
  spaces: Data[]
  scope: string
  select: (id: string) => void
  threads: Data[]
  chosen?: Data
  open: (t: Data, fresh?: boolean) => void
  fresh: () => void
  refresh: (more: boolean) => void
  loading: boolean
  more: boolean
  active: Record<string, string>
  pins: string[]
  pin: (id: string) => void
}
function Entry({
  icon: Icon,
  label,
  action,
  disabled = false,
}: {
  icon: LucideIcon
  label: string
  action: () => void
  disabled?: boolean
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={action}
      style={({ pressed }) => [
        s.entry,
        { backgroundColor: pressed ? p.input : 'transparent', opacity: disabled ? 0.5 : 1 },
      ]}
    >
      <Icon size={19} color={ink} />
      <Text style={[s.p, { flex: 1 }]}>{label}</Text>
    </Pressable>
  )
}
export function Drawer({
  panel,
  show,
  navigate,
  ready,
  available,
  busy,
  info,
  spaces,
  scope,
  select,
  threads,
  chosen,
  open,
  fresh,
  refresh,
  loading,
  more,
  active,
  pins,
  pin,
}: Props) {
  const insets = useSafeAreaInsets()
  const [query, search] = useState('')
  const current = spaces.find((w) => w.id === scope)
  const close = () => show('')
  const sessions = panel === 'sessions',
    spacesOnly = panel === 'spaces'
  const visible = threads
    .filter((t) => t.title.toLowerCase().includes(query.trim().toLowerCase()))
    .sort(
      (a, b) =>
        (pins.includes(a.id) ? pins.indexOf(a.id) : pins.length) -
        (pins.includes(b.id) ? pins.indexOf(b.id) : pins.length),
    )
  const tools = (
    <>
      <Entry label={l.devices} icon={Monitor} action={() => navigate(0)} />
      <Entry label={l.settings} icon={Settings2} action={() => navigate(4)} />
    </>
  )
  return (
    <Modal visible={!!panel} onRequestClose={close} transparent animationType="fade">
      <KeyboardAvoidingView
        behavior={Platform.OS === 'web' ? undefined : 'padding'}
        style={{ flex: 1, backgroundColor: 'rgba(0,0,0,.5)', justifyContent: 'flex-end' }}
      >
        <Pressable
          accessibilityLabel="关闭遮罩"
          accessibilityRole="button"
          style={StyleSheet.absoluteFill}
          onPress={close}
        />
        <View
          style={[
            {
              backgroundColor: paper,
              paddingHorizontal: 14,
              paddingTop: sessions ? Math.max(10, insets.top) : 10,
              paddingBottom: Math.max(16, insets.bottom),
            },
            sessions
              ? {
                  width: '88%',
                  maxWidth: 390,
                  flex: 1,
                  borderTopRightRadius: 22,
                  borderBottomRightRadius: 22,
                }
              : {
                  maxHeight: '83%',
                  borderTopLeftRadius: 22,
                  borderTopRightRadius: 22,
                  width: '100%',
                  maxWidth: 720,
                  alignSelf: 'center',
                },
          ]}
        >
          <View style={s.spread}>
            <Text style={[s.title, { paddingLeft: 12 }]}>
              {sessions ? l.sessions : spacesOnly ? l.chooseSpace : '快捷操作'}
            </Text>
            <View style={s.row}>
              {sessions && available && (
                <Tool icon={RefreshCw} label="刷新会话" disabled={loading} action={() => refresh(false)} />
              )}
              <Tool icon={X} label={l.close} action={close} />
            </View>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            style={{ flexShrink: 1 }}
            contentContainerStyle={{ paddingBottom: 14, gap: 4 }}
          >
            {spacesOnly ? (
              <>
                {spaces.map((w) => {
                  return (
                    <Pressable
                      accessibilityRole="button"
                      key={w.id}
                      disabled={busy}
                      onPress={() => select(w.id)}
                      style={[
                        s.entry,
                        { paddingVertical: 12, backgroundColor: w.id === scope ? p.input : 'transparent' },
                      ]}
                    >
                      <Folder color={sub} size={19} />
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text style={s.p}>{w.name}</Text>
                        <Text style={s.small}>{w.path || '主目录'}</Text>
                      </View>
                      {w.id === scope && <Check size={18} color={green} />}
                    </Pressable>
                  )
                })}
                <Text style={[s.muted, { padding: 12 }]}>
                  在电脑「连接设置 → 自动共享所有 Codex 项目」中管理共享项目。
                </Text>
              </>
            ) : (
              <>
                {ready && (
                  <>
                    <Entry label={l.newChat} icon={SquarePen} disabled={busy} action={fresh} />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={l.chooseSpace}
                      onPress={() => show('spaces')}
                      style={s.entry}
                    >
                      <Folder color={sub} size={19} />
                      <Text style={[s.p, { flex: 1 }]} numberOfLines={1}>
                        {current?.name}
                      </Text>
                      <ChevronDown size={16} color={sub} />
                    </Pressable>
                    {info?.flags.cli && !scope && info.role !== 'viewer' && (
                      <Entry
                        label="CLI 单次任务"
                        icon={Terminal}
                        action={() => open({ id: 'cli', title: 'CLI 单次任务', attached: true }, true)}
                      />
                    )}
                  </>
                )}
                {sessions && ready && (
                  <>
                    <Field
                      value={query}
                      onChangeText={search}
                      placeholder={l.search}
                      accessibilityLabel={l.search}
                      style={{ marginVertical: 8 }}
                    />
                    {!info?.flags.history && available && (
                      <Text style={[s.muted, { paddingHorizontal: 10, paddingBottom: 10 }]}>
                        查看电脑历史，请在电脑开启「同目录历史会话」。
                      </Text>
                    )}
                    {!visible.length && (
                      <Text style={[s.muted, { padding: 12 }]}>
                        {loading
                          ? '正在读取…'
                          : !available
                            ? 'Codex 暂时离线'
                            : query
                              ? '没有匹配的会话'
                              : l.empty}
                      </Text>
                    )}
                    {visible.map((t) => {
                      const pinned = pins.includes(t.id),
                        running = active[t.id] || t.status === 'active'
                      return (
                        <View
                          key={t.id}
                          style={[
                            s.row,
                            {
                              gap: 0,
                              borderRadius: 12,
                              backgroundColor: chosen?.id === t.id ? p.input : 'transparent',
                            },
                          ]}
                        >
                          <Pressable
                            accessibilityRole="button"
                            disabled={busy}
                            onPress={() => open(t)}
                            style={{ flex: 1, gap: 4, padding: 11 }}
                          >
                            <Text numberOfLines={2} style={s.p}>
                              {t.title}
                            </Text>
                            <View style={s.row}>
                              <MessageSquare size={12} color={running ? green : sub} />
                              <Text
                                style={[s.small, { flex: 1, color: running ? green : sub }]}
                                numberOfLines={1}
                              >
                                {running ? l.running : t.source === 'remote' ? '手机' : '电脑'}
                                {t.updated
                                  ? ' · ' +
                                    new Date(t.updated * 1000).toLocaleString('zh-CN', {
                                      month: 'numeric',
                                      day: 'numeric',
                                      hour: '2-digit',
                                      minute: '2-digit',
                                      hour12: false,
                                    })
                                  : ''}
                              </Text>
                            </View>
                          </Pressable>
                          <Tool
                            label={pinned ? l.unpin : l.pin}
                            action={() => pin(t.id)}
                            color={pinned ? green : sub}
                            icon={pinned ? PinOff : Pin}
                            size={16}
                          />
                        </View>
                      )
                    })}
                    {more && <Button soft title={l.more} disabled={loading} action={() => refresh(true)} />}
                  </>
                )}
                {!sessions && (
                  <>
                    <View style={s.divider} />
                    {tools}
                  </>
                )}
              </>
            )}
          </ScrollView>
          {sessions && <View style={{ borderTopWidth: 1, borderColor: line, paddingTop: 6 }}>{tools}</View>}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}
