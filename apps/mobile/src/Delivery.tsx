import React, { useState, useContext, useRef, useEffect } from 'react'
import { View, Text, Pressable, Modal, Image, ActivityIndicator, Platform, ScrollView } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { FileText, Image as Photo, Download, X, FolderOpen, Expand } from 'lucide-react-native'
import { base64 } from '@scure/base'
import { imageMime, type Resource } from '../../../packages/protocol/rich.ts'
import { download } from '../../../packages/protocol/file.ts'
import type { RemoteClient } from '../../../packages/protocol/client.ts'
import { shareBytes } from './device'
import { s, Tool, sub, ink, line, green, paper } from './ui'
import { palette as p } from './hub.json'

export const ThreadContext = React.createContext<{
  client: RemoteClient | null
  threadId: string
  enabled: boolean
  freeze: () => void
}>({ client: null, threadId: '', enabled: false, freeze: () => {} })
export type Attachment = { file: Resource; handle?: string; auto?: boolean }

export function Delivery({ file, handle, auto }: Attachment) {
  const { client, threadId, enabled, freeze } = useContext(ThreadContext)
  const [uri, setUri] = useState('')
  const [detail, setDetail] = useState(false)
  const [full, setFull] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [size, setSize] = useState('')
  const [ratio, setRatio] = useState(1.65)
  const alive = useRef(false)
  const lock = useRef(false)
  const tried = useRef(false)
  const allowed = !!(enabled && handle && client)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  async function fetchFile(preview: boolean) {
    if (lock.current || !client || !allowed || !handle) return
    lock.current = true
    setBusy(true)
    fail('')
    const workspace = client.workspaceId
    const valid = () => alive.current && client.workspaceId === workspace
    try {
      const ref = await client.call({ type: 'workspace.attachment.get', payload: { threadId, handle } })
      const { bytes, name } = await download(async (h) => {
        if (!valid()) throw Error('已切换会话')
        return (await client.call({ type: 'workspace.file.chunk', payload: { handle: h } })).data
      }, ref)
      if (!valid()) return
      setSize(
        bytes.length >= 1048576
          ? (bytes.length / 1048576).toFixed(1) + ' MiB'
          : Math.ceil(bytes.length / 1024) + ' KiB',
      )
      if (preview) {
        const mime = imageMime(bytes)
        if (!mime) throw Error('图片格式不支持预览')
        setUri('data:' + mime + ';base64,' + base64.encode(bytes))
      } else await shareBytes(bytes, name)
    } catch (e) {
      if (valid())
        fail(e instanceof Error && e.message.length < 100 ? e.message : '未能读取附件，请刷新会话后重试。')
    } finally {
      lock.current = false
      if (alive.current) setBusy(false)
    }
  }
  useEffect(() => {
    if (auto && allowed && file.image && !tried.current) {
      tried.current = true
      void fetchFile(true)
    }
  }, [auto, allowed, file.image])
  const Icon = file.image ? Photo : FileText
  const action = () => {
    freeze()
    if (uri) setFull(true)
    else if (file.image && allowed) void fetchFile(true)
    else setDetail(!detail)
  }
  const hint = !enabled
    ? '需电脑开放「会话图片与交付文件」并使用操作员身份'
    : !handle
      ? '仅电脑可用 · 点按查看路径'
      : file.image && !uri
        ? '点按预览'
        : '点按查看位置'
  return (
    <View
      style={{
        borderRadius: 14,
        borderWidth: 1,
        borderColor: line,
        overflow: 'hidden',
        backgroundColor: p.chip,
      }}
    >
      {!!uri && (
        <Pressable accessibilityRole="button" accessibilityLabel="放大图片" onPress={action}>
          <Image
            source={{ uri }}
            resizeMode="contain"
            style={{ width: '100%', aspectRatio: ratio, maxHeight: 360, backgroundColor: '#101012' }}
            onLoad={({ nativeEvent: { source } }) => {
              if (source?.width && source.height)
                setRatio(Math.min(3, Math.max(0.7, source.width / source.height)))
            }}
            onError={() => {
              setUri('')
              fail('无法显示这张图片')
            }}
          />
          <View
            style={{
              position: 'absolute',
              top: 8,
              right: 8,
              backgroundColor: '#111b',
              padding: 6,
              borderRadius: 9,
            }}
          >
            <Expand size={16} color="white" />
          </View>
        </Pressable>
      )}
      <View style={[s.row, { paddingHorizontal: 12, paddingVertical: 10, gap: 7 }]}>
        <Pressable
          accessibilityRole="button"
          onPress={action}
          disabled={busy}
          style={[s.row, { flex: 1, minHeight: 40 }]}
        >
          <View style={{ backgroundColor: '#29364a', padding: 9, borderRadius: 10 }}>
            <Icon size={20} color={green} />
          </View>
          <View style={{ flex: 1, gap: 4 }}>
            <Text
              selectable={false}
              numberOfLines={2}
              style={{ fontSize: 14, fontWeight: '600', color: ink }}
            >
              {file.name}
            </Text>
            <Text style={[s.small, { lineHeight: 17 }]}>
              {busy ? '正在读取…' : uri ? size + ' · 点击放大' : hint}
            </Text>
          </View>
        </Pressable>
        {busy ? (
          <ActivityIndicator color={green} />
        ) : allowed && Platform.OS !== 'web' ? (
          <Tool
            label="保存或分享"
            icon={Download}
            action={() => {
              freeze()
              void fetchFile(false)
            }}
            color={green}
          />
        ) : (
          <Tool
            icon={FolderOpen}
            label="查看位置"
            action={() => {
              freeze()
              setDetail(!detail)
            }}
            color={sub}
          />
        )}
      </View>
      {detail && (
        <Text selectable style={[s.muted, { paddingHorizontal: 12, paddingBottom: 10 }]}>
          {file.href || file.name}
        </Text>
      )}
      {!!error && (
        <Text selectable style={[s.muted, { color: p.warm, paddingHorizontal: 12, paddingBottom: 10 }]}>
          {error}
        </Text>
      )}
      {full && !!uri && (
        <Modal visible animationType="fade" onRequestClose={() => setFull(false)}>
          <SafeAreaView style={{ flex: 1, backgroundColor: paper }}>
            <View style={[s.spread, { padding: 12 }]}>
              <Text style={[s.p, { flex: 1 }]} numberOfLines={2}>
                {file.name}
              </Text>
              <Tool icon={X} label="关闭图片" action={() => setFull(false)} />
            </View>
            <ScrollView
              contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}
              maximumZoomScale={4}
            >
              <Image source={{ uri }} resizeMode="contain" style={{ width: '100%', aspectRatio: ratio }} />
            </ScrollView>
          </SafeAreaView>
        </Modal>
      )}
    </View>
  )
}
