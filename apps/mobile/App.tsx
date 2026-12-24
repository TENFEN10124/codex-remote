import React, { useRef, useState, useEffect } from 'react'
import {
  AppState,
  BackHandler,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  StatusBar,
} from 'react-native'
import { SafeAreaView, SafeAreaProvider } from 'react-native-safe-area-context'
import { CameraView, useCameraPermissions } from 'expo-camera'
import {
  Monitor,
  Menu,
  SquarePen,
  SlidersHorizontal,
  Plus,
  RefreshCw,
  ArrowLeft,
  ArrowUp,
  Square,
  ChevronRight,
  ChevronDown,
  LockKeyhole,
  Folder,
} from 'lucide-react-native'
import { RemoteClient, ThreadInUseError } from '../../packages/protocol/client.ts'
import { DirectClientTransport } from '../../packages/protocol/transport.ts'
import { fingerprint, identity } from '../../packages/crypto/index.ts'
import {
  invitation,
  tunnelEndpoint,
  type Action,
  type RemoteEvent,
  type Status,
} from '../../packages/protocol/index.ts'
import { local, load, save, share, random, type Device } from './src/device'
import { bookmark, bookmarkKey, parseBookmark, restoreTarget, type Bookmark } from './src/resume'
import { ThreadContext } from './src/Delivery'
import { ChatDock, MessageSurface } from './src/ChatDock'
import { Timeline } from './src/Timeline'
import { ModelPicker, intensity, type Choice, type Selection } from './src/ModelPicker'
import { Button, Field, Intro, Brand, Tool, s, green, sub, ink, paper, red } from './src/ui'

import { Drawer, type Panel } from './src/Drawer'
import { labels as l, palette as p } from './src/hub.json'

type Data = Record<string, any>
const routeLabel = { lan: '局域网直连', tunnel: '隧道直连' }
const sameRoute = (a: Device, b?: Device) =>
  a.agent === b?.agent && a.mode === b.mode && a.endpoint === b.endpoint
const statuses = {
  offline: '未连接',
  waiting: '等待重连',
  connecting: '连接中',
  invalid: '校验失败',
  online: '已连接',
}
const roles: Record<string, string> = {
  viewer: '只读',
  operator: '操作员',
  reviewer: '操作员',
  admin: '操作员',
}
const modes: Record<string, string> = {
  managed: '托管服务',
  standalone: '独立 App Server',
  offline: 'Codex 离线',
  cli: 'CLI 单次任务',
}
const resultLabel: Record<string, string> = { completed: '已完成', interrupted: '已停止', failed: '执行失败' }
const receiptKey = (c: RemoteClient) => 'pending.' + c.agent
function update(rows: Data[], e: RemoteEvent) {
  const p = e.payload
  if (e.type === 'codex.turn.completed')
    return [
      ...rows.filter((m) => m.id !== p.turnId || m.kind !== 'result'),
      { kind: 'result', id: p.turnId, turnId: p.turnId, text: resultLabel[p.status] || p.status },
    ]
  if (!e.type.startsWith('codex.item.')) return rows
  const id = p.item?.id || p.id
  const index = rows.findIndex((i) => i.id === id && i.turnId === p.turnId)
  const prev = index === -1 ? null : rows[index]
  const value = p.item || { ...prev, id, kind: p.kind, text: ((prev?.text || '') + p.text).slice(-40000) }
  const row = { ...value, turnId: p.turnId }
  if (index === -1) {
    if (rows.length < 450) return [...rows, row]
    const drop = rows.findIndex(
      (m) => !['agentMessage', 'userMessage', 'result'].includes(m.kind) || m.phase === 'commentary',
    )
    return [...rows.filter((_, i) => i !== Math.max(0, drop)), row]
  }
  return rows.map((i, n) => (n === index ? row : i))
}

export default function App() {
  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: paper }}>
        <StatusBar barStyle="light-content" />
        <Console />
      </SafeAreaView>
    </SafeAreaProvider>
  )
}
function Console() {
  const [tab, setTab] = useState(1)
  const [restoring, setRestoring] = useState(false)
  const [lastSpace, setLastSpace] = useState('')
  const [slow, setSlow] = useState(false)
  const launchTarget = useRef<Bookmark | undefined>(undefined)
  const writes = useRef(Promise.resolve())
  function storeBookmark(agent: string, value?: Bookmark) {
    // A slow secure-store write must not overwrite a later selection.
    writes.current = writes.current
      .then(() => save(bookmarkKey(agent), value ? JSON.stringify(value) : ''))
      .catch(fail)
  }
  const [seed, setSeed] = useState<Uint8Array>()
  const [devices, setDevices] = useState<Device[]>([])
  const [device, setDevice] = useState<Device>()
  const [status, setStatus] = useState<Status>('offline')
  const [info, setInfo] = useState<Data>()
  const [pair, setPair] = useState('')
  const [code, setCode] = useState('')
  const [tunnel, setTunnel] = useState('')
  const [camera, permission] = useCameraPermissions()
  const [notice, tell] = useState('')
  const [threads, setThreads] = useState<Data[]>([])
  const [next, setNext] = useState<string>()
  const [thread, choose] = useState<Data>()
  const [before, older] = useState<string>()
  const [messages, setMessages] = useState<Data[]>([])
  const [active, setActive] = useState<Record<string, string>>({})
  const [picker, setPicker] = useState(false)
  const [modelList, setModelList] = useState<Choice[]>([])
  const [loadingModels, setLoadingModels] = useState(false)
  const [modelError, setModelError] = useState('')
  const [preferences, setPreferences] = useState<Record<string, Selection>>({})
  const [scope, setScope] = useState('')
  const selection = preferences[scope] ?? {}
  const selectedModel = modelList.find((m) => m.model === selection.model)
  const [panel, show] = useState<Panel>('')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [queue, setQueue] = useState<Data[]>([])
  const [watchQueue, setWatchQueue] = useState(false)
  const watchUntil = useRef(0)
  const [conflict, setConflict] = useState('')
  const draftKey = JSON.stringify([scope, thread?.id || ''])
  const draft = drafts[draftKey] || ''
  function edit(value: string) {
    setDrafts((old) => {
      const entries = Object.entries(old).filter(([key]) => key !== draftKey)
      if (value) entries.push([draftKey, value])
      return Object.fromEntries(entries.slice(-24))
    })
  }
  const pinKey = device ? 'pinned.' + device.agent + '.' + (scope || 'main') : ''
  const [pinState, setPinState] = useState({ key: '', ids: [] as string[] })
  const pins = pinState.key === pinKey ? pinState.ids : []
  useEffect(() => {
    if (!pinKey) return
    let cancelled = false
    void load(pinKey)
      .then((raw) => {
        if (cancelled) return
        const ids: unknown = JSON.parse(raw || '[]')
        setPinState({
          key: pinKey,
          ids: Array.isArray(ids) ? ids.filter((v) => typeof v === 'string').slice(0, 16) : [],
        })
      })
      .catch(fail)
    return () => {
      cancelled = true
    }
  }, [pinKey])
  function togglePin(id: string) {
    if (!pinKey || pinState.key !== pinKey) return
    if (!pins.includes(id) && pins.length >= 16) {
      show('')
      tell('每个工作区最多置顶 16 条会话，请先取消一条置顶。')
      return
    }
    const ids = pins.includes(id) ? pins.filter((key) => key !== id) : [id, ...pins]
    setPinState({ key: pinKey, ids })
    void save(pinKey, JSON.stringify(ids)).catch(fail)
  }
  const [loading, setLoading] = useState(false)
  const [reading, setReading] = useState(false)
  const [follow, setFollow] = useState(true)
  const [scrollable, setScrollable] = useState(false)
  const viewport = useRef(0)
  const contentHeight = useRef(0)
  const messageSurface = useRef<React.ComponentRef<typeof View>>(null)
  const [dockHeight, setDockHeight] = useState(0)
  const listVersion = useRef(0)
  const readVersion = useRef(0)
  const readingEvents = useRef<RemoteEvent[] | null>(null)
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [unknown, setUnknown] = useState(false)
  const current = useRef<RemoteClient | null>(null)
  const selected = useRef<Data | undefined>(undefined)
  const clickLock = useRef(false)
  const scanner = useRef(false)
  const log = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const canWrite = !!info && info.role !== 'viewer'
  const ready = !!info && status === 'online'
  const activeId = thread && active[thread.id]
  const self = seed ? fingerprint(identity(seed)) : '…'
  const spaces: Data[] = info?.workspaces ?? [{ id: '', name: info?.workspace }]
  const space = spaces.find((w) => w.id === scope) || spaces[0]
  const available = ready && !['offline', 'cli'].includes(info!.mode)
  const desktopBusy = thread?.status === 'active' && !activeId
  const queueEnabled = !!(canWrite && available && info?.flags?.queue && thread && thread.id !== 'cli')
  const watchDesktop = desktopBusy || (queueEnabled && (queue.length > 0 || watchQueue))
  const chat = tab === 1
  const cover = !ready || restoring || info?.mode === 'offline'
  const locked = busy || cover
  useEffect(() => {
    if (!cover || !device || status === 'offline') {
      setSlow(false)
      return
    }
    const timer = setTimeout(() => setSlow(true), 10000)
    return () => clearTimeout(timer)
  }, [cover, device?.agent, status === 'offline'])
  useEffect(() => {
    if (!device || cover || !space || space.id !== scope) return
    const value = bookmark(scope, space.name, thread?.id)
    setLastSpace(value.label)
    storeBookmark(device.agent, value)
  }, [device?.agent, cover, scope, space?.id, space?.name, thread?.id])
  const roleHint = '本机为只读。请在电脑「配对设备 → 改权限」中选择操作员，确认后即可发送。'
  const [keyboard, setKeyboard] = useState(false)
  useEffect(() => {
    const up = Keyboard.addListener('keyboardDidShow', () => setKeyboard(true))
    const down = Keyboard.addListener('keyboardDidHide', () => setKeyboard(false))
    return () => {
      up.remove()
      down.remove()
    }
  }, [])
  async function fetchModels() {
    const c = current.current
    if (!c || !available || loadingModels) return
    setLoadingModels(true)
    setModelError('')
    try {
      const result = await c.call({ type: 'codex.model.list', payload: {} })
      if (c === current.current) setModelList(result.models)
    } catch {
      if (c === current.current) setModelError('无法获取模型，请刷新后重试。')
    } finally {
      if (c === current.current) setLoadingModels(false)
    }
  }
  function resetProject(id: string) {
    setPicker(false)
    if (current.current) current.current.workspaceId = id || undefined
    ++listVersion.current
    setScope(id)
    setLoading(false)
    show('')
    setPath('')
    setThreads([])
    setNext(undefined)
    clearThread()
    tell('')
  }
  function selectProject(id: string) {
    if (busy || !current.current) return
    if (scope === id) {
      setTab(1)
      show('')
      return
    }
    resetProject(id)
    setTab(1)
    if (available) void refresh()
  }
  function fail(e: unknown) {
    tell(e instanceof Error ? e.message : '操作失败')
  }
  function clearThread() {
    setRestoring(false)
    setConflict('')
    setQueue([])
    setWatchQueue(false)
    watchUntil.current = 0
    ++readVersion.current
    readingEvents.current = null
    setReading(false)
    setFollow(true)
    setScrollable(false)
    selected.current = undefined
    choose(undefined)
    older(undefined)
    setMessages([])
  }
  const resumeOnLaunch = useRef(false)
  function pauseConnection() {
    void save('pauseReconnect', '1').catch(fail)
    disconnect()
  }
  function disconnect() {
    const c = current.current
    current.current = null
    c?.transport.disconnect()
    setDevice(undefined)
    setLastSpace('')
    setInfo(undefined)
    setStatus('offline')
    setSlow(false)
    resetProject('')
    setDrafts({})
    setPreferences({})
    setModelList([])
    setLoadingModels(false)
    setModelError('')
    setPinState({ key: '', ids: [] })
    setActive({})
    setUnknown(false)
    setPair('')
    setCode('')
    setTunnel('')
    setTab(0)
    tell('')
  }
  useEffect(() => {
    let mounted = true
    Promise.all([local(), load('pauseReconnect')])
      .then(async ([{ bytes, devices }, paused]) => {
        const resume = !!devices.length && paused !== '1' && Platform.OS !== 'web'
        const saved = resume ? await load(bookmarkKey(devices[0].agent)).catch(() => null) : null
        if (!mounted) return
        launchTarget.current = parseBookmark(saved)
        resumeOnLaunch.current = resume
        if (!resume) setTab(0)
        setSeed(bytes)
        setDevices(devices)
      })
      .catch((e) => {
        if (mounted) {
          setTab(0)
          fail(e)
        }
      })
    const listener = AppState.addEventListener('change', (state) => {
      const c = current.current
      if (!c) return
      if (state === 'background') {
        setSlow(false)
        if (!c.token) {
          Keyboard.dismiss()
          setKeyboard(false)
          setPicker(false)
          show('')
          setTab(1)
          tell('')
        }
        c.transport.disconnect()
      } else if (state === 'active' && c.transport.getStatus() === 'offline') {
        setSlow(false)
        c.transport.connect()
      }
    })
    return () => {
      mounted = false
      current.current?.transport.disconnect()
      listener.remove()
    }
  }, [])
  useEffect(() => {
    // Successful sync puts the selected route first. Never rotate through other hosts.
    if (!seed || !resumeOnLaunch.current) return
    resumeOnLaunch.current = false
    if (!devices[0] || current.current || pair) return
    connect(devices[0], undefined, launchTarget.current)
    launchTarget.current = undefined
  }, [seed, devices, pair])
  useEffect(() => {
    if (Platform.OS !== 'android') return
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (busy) return true
      if (pair) {
        disconnect()
        return true
      }
      if (panel) {
        show('')
        return true
      }
      if (tab === 1) {
        if (cover || !thread) return false
        show('sessions')
        if (available) void refresh()
        return true
      }
      if (tab !== 0) {
        setTab(device ? 1 : 0)
        return true
      }
      return false
    })
    return () => back.remove()
  }, [tab, thread, device, cover, busy, pair, panel, available])
  function remember(list: Device[]) {
    setDevices(list)
    void save('directDevicesV2', JSON.stringify(list)).catch(fail)
  }
  async function refresh(c = current.current, cursor?: string) {
    if (!c) return
    const seq = ++listVersion.current
    setLoading(true)
    try {
      const r = await c.call({ type: 'codex.thread.list', payload: { cursor } })
      if (c !== current.current || seq !== listVersion.current) return
      setThreads((prev) =>
        cursor ? [...new Map([...prev, ...r.threads].map((t) => [t.id, t])).values()] : r.threads,
      )
      setNext(r.cursor || undefined)
    } catch (e) {
      if (current.current === c && seq === listVersion.current) fail(e)
    } finally {
      if (seq === listVersion.current) setLoading(false)
    }
  }
  async function history(t: Data, cursor?: string, background = false, resume = false) {
    const c = current.current
    if (!c || t.id === 'cli') return
    const seq = ++readVersion.current
    const events: RemoteEvent[] = []
    readingEvents.current = events
    if (resume) setRestoring(true)
    if (!background) setReading(true)
    if (cursor) setFollow(false)
    try {
      const r = await c.call({ type: 'codex.thread.read', payload: { threadId: t.id, cursor } })
      if (current.current !== c || selected.current?.id !== t.id || seq !== readVersion.current) return
      if (r.thread?.id !== t.id || !Array.isArray(r.items)) throw Error('会话内容无法核对，请刷新后重试')
      if (!cursor && r.queue) {
        setQueue(r.queue.items)
        if (r.queue.items.length || r.queue.more) watchUntil.current = Date.now() + 900000
        setWatchQueue(Date.now() < watchUntil.current)
      } else if (!cursor && r.queue === null && !background) {
        tell('队列状态暂不可用，请在电脑核对后再发送。')
      }
      selected.current = r.thread
      choose(r.thread)
      const snapshot = events.reduce<Data[]>((rows, e) => update(rows, e), r.items)
      setMessages((old) =>
        cursor
          ? [...r.items, ...old]
          : background && old.length && r.cursor && before
            ? [...old.filter((row) => !snapshot.some((i) => i.turnId === row.turnId)), ...snapshot]
            : snapshot,
      )
      if (!background || !r.cursor || !before) older(r.cursor || undefined)
      if (r.truncated && !background) tell('本页部分内容过长，已优先保留对话。')
    } catch (e) {
      if (c === current.current && seq === readVersion.current) {
        if (resume) {
          clearThread()
          tell('上次会话暂时无法读取，请在侧栏重新选择。')
        } else fail(e)
      }
    } finally {
      if (seq === readVersion.current) {
        readingEvents.current = null
        setRestoring(false)
        setReading(false)
      }
    }
  }
  useEffect(() => {
    if (!available || !watchDesktop || !thread || tab !== 1) return
    const timer = setInterval(() => {
      if (!clickLock.current && !readingEvents.current && selected.current?.id === thread.id)
        void history(thread, undefined, true)
    }, 5000)
    return () => clearInterval(timer)
  }, [available, watchDesktop, thread?.id, tab, before])
  function open(t: Data, fresh = false) {
    show('')
    clearThread()
    selected.current = t
    choose(t)
    setTab(1)
    if (!fresh) void history(t)
  }
  async function checkReceipt(c: RemoteClient) {
    const key = await load(receiptKey(c))
    if (!key || c !== current.current) return
    setUnknown(true)
    const r = await c.call({ type: 'system.receipt', payload: { key } })
    if (c !== current.current) return
    if (!r.receipt?.result) {
      tell('上一次任务状态未确认，请查看会话历史后再决定是否发送。')
      return
    }
    await save(receiptKey(c), '')
    setUnknown(false)
    const result = r.receipt.result
    if (
      result.errorCode === 'THREAD_IN_USE' &&
      result.threadId === selected.current?.id &&
      (result.workspaceId || '') === (c.workspaceId || '')
    ) {
      setConflict(JSON.stringify([c.workspaceId || '', result.threadId]))
      tell('')
      return
    }
    if (result.result?.queued) {
      tell('上次消息已加入原会话队列，请查看记录，勿重复发送。')
      if (!readingEvents.current && result.result.threadId === selected.current?.id)
        void history(selected.current!)
      return
    }
    tell(r.receipt.result.error || '已确认上次提交，请查看会话记录。')
  }
  function connect(d: Device, token?: string, saved?: Bookmark) {
    if (!seed) return
    disconnect()
    setDevice(d)
    if (!token) {
      setTab(1)
      setLastSpace(saved?.label || d.name.split(' · ').slice(1).join(' · '))
    }
    setPair(token ? 'pending' : '')
    const transport = new DirectClientTransport({
      mode: d.mode,
      endpoint: d.endpoint,
      seed,
      target: d.agent,
      random,
      createSocket: (url) => new WebSocket(url),
    })
    const c = (current.current = new RemoteClient(transport, token))
    let initial = true
    let resuming = !token
    c.onStatus = (value) => {
      if (c === current.current) {
        setStatus(value)
        if (value !== 'online') {
          initial = true
          resuming = !c.token
          ++readVersion.current
          ++listVersion.current
          readingEvents.current = null
          setLoading(false)
          setReading(false)
          setRestoring(false)
          setInfo(undefined)
        }
        if (value === 'invalid') tell('电脑身份或直连协议校验失败，请核对配对码。')
      }
    }
    c.onPair = () => {
      setPair('')
      tell('')
      setTab(1)
    }
    c.onRevoked = () => {
      if (c !== current.current) return
      storeBookmark(d.agent)
      pauseConnection()
      remember(devices.filter((v) => v.agent !== d.agent))
      tell('电脑已撤销此设备')
    }
    c.onError = (message) => {
      if (current.current === c && transport.getStatus() === 'online') tell(message)
    }
    c.onSync = (data) => {
      if (c !== current.current || transport.getStatus() !== 'online') return
      if (saved) {
        const target = restoreTarget(saved, data.workspaces)
        saved = undefined
        if (target) {
          resetProject(target.workspace)
          if (target.thread && data.mode !== 'cli') {
            // Only use the ID to read. Never render or send to an unverified thread.
            selected.current = { id: target.thread }
          }
        } else tell('上次工作区已停止共享，已切回主目录。')
      }
      if (c.workspaceId && !data.workspaces?.some((w: Data) => w.id === c.workspaceId)) {
        resetProject('')
        tell('此工作区已停止共享，已切回主目录。')
        initial = true
      }
      if (data.role === 'viewer') {
        setDrafts({})
        setPicker(false)
      }
      if (!data.flags?.queue || data.role === 'viewer') {
        setQueue([])
        setWatchQueue(false)
        watchUntil.current = 0
      }
      setInfo(data)
      setActive(Object.fromEntries(data.active))
      if (data.mode === 'offline') resuming = true
      if (data.mode === 'cli') resuming = false
      if (!initial && !data.reset && !(resuming && data.mode !== 'offline')) return
      initial = false
      const named = { ...d, name: data.name + ' · ' + data.workspace }
      setDevice(named)
      void save('pauseReconnect', '').catch(fail)
      remember([named, ...devices.filter((v) => !sameRoute(v, d))].slice(0, 6))
      void checkReceipt(c).catch(fail)
      if (!['offline', 'cli'].includes(data.mode)) {
        void refresh(c)
        if (selected.current && selected.current.id !== 'cli' && (resuming || !readingEvents.current)) {
          if (resuming) setFollow(true)
          void history(selected.current, undefined, true, resuming)
        }
        resuming = false
      }
    }
    c.onEvent = (e) => {
      if (c !== current.current) return
      const p = e.payload
      const inProject = (p.workspaceId || '') === (c.workspaceId || '')
      if (e.type === 'codex.turn.started') setActive((old) => ({ ...old, [p.threadId]: p.turnId }))
      if (e.type === 'codex.turn.completed') {
        setActive((old) => {
          const next = { ...old }
          delete next[p.threadId]
          return next
        })
        if (inProject && p.threadId !== 'cli') {
          void refresh(c)
          if (selected.current?.id === p.threadId) {
            selected.current = { ...selected.current, status: 'idle' }
            choose(selected.current)
          }
        }
      }
      if (e.type === 'system.ready') initial = true
      if (inProject && p.threadId && p.threadId === selected.current?.id) {
        readingEvents.current?.push(e)
        setMessages((old) => update(old, e))
      }
    }
    if (AppState.currentState !== 'background') transport.connect()
  }
  function importCode(input: string) {
    try {
      const v = invitation.parse(JSON.parse(input.trim()))
      if (
        v.expires <= Date.now() ||
        v.expires > Date.now() + 240000 ||
        (Platform.OS !== 'web' && v.endpoint.startsWith('ws://127.0.0.1:'))
      )
        throw Error()
      connect({ agent: v.agent, mode: v.mode, endpoint: v.endpoint, name: '等待电脑确认' }, v.token)
    } catch {
      tell('请在电脑配置面板刷新二维码，再扫描有效的局域网或隧道直连码')
      setPair('paste')
    }
  }
  async function scan() {
    if (!camera?.granted && !(await permission()).granted) {
      tell('相机不可用，请粘贴配对信息')
      setPair('paste')
      return
    }
    scanner.current = false
    setPair('scan')
  }
  async function run(action: Action, after?: (r: Data) => void, prepare?: 'new' | 'fork') {
    const c = current.current
    if (!ready || !c || clickLock.current) return
    const task = action.type === 'codex.turn.start' || action.type === 'codex.cli.run'
    clickLock.current = true
    setBusy(true)
    tell('')
    const key = c.nextId()
    const project = c.workspaceId
    try {
      if (prepare && action.type === 'codex.turn.start') {
        const sourceId = action.payload.threadId
        const { thread: created } = await c.call(
          prepare === 'fork'
            ? { type: 'codex.thread.fork', payload: { threadId: sourceId } }
            : { type: 'codex.thread.start', payload: {} },
        )
        if (current.current !== c || project !== c.workspaceId || (selected.current?.id || '') !== sourceId)
          return
        if (!created?.id || created.id === sourceId) throw Error('无法确认新会话，未发送消息')
        open(created, prepare === 'new')
        const text = action.payload.text
        action = {
          type: 'codex.turn.start',
          payload: { ...action.payload, threadId: created.id, queueIfBusy: undefined },
        }
        setDrafts((old) => {
          const next = { ...old, [JSON.stringify([scope, created.id])]: text }
          delete next[draftKey]
          return next
        })
        setThreads((old) => [created, ...old.filter((t) => t.id !== created.id)])
      }
      if (!prepare && action.type === 'codex.turn.start' && !info?.directChat && !thread?.attached) {
        await c.call({ type: 'codex.thread.resume', payload: { threadId: action.payload.threadId } })
      }
      if (task) await save(receiptKey(c), key)
      if (c !== current.current || project !== c.workspaceId) {
        if (task) await save(receiptKey(c), '')
        return
      }
      const r = await c.call(action, key)
      if (task) await save(receiptKey(c), '')
      if (current.current === c && project === c.workspaceId) after?.(r)
    } catch (e) {
      if (c === current.current) {
        if (
          e instanceof ThreadInUseError &&
          action.type === 'codex.turn.start' &&
          selected.current?.id === action.payload.threadId &&
          project === c.workspaceId
        ) {
          // The server rejected resume before turn/start. No task was submitted.
          setConflict(JSON.stringify([scope, action.payload.threadId]))
          try {
            await save(receiptKey(c), '')
          } catch (storageError) {
            setUnknown(true)
            fail(storageError)
          }
          return
        }
        fail(e)
        if (task && (await load(receiptKey(c))) === key && current.current === c) {
          setUnknown(true)
          void checkReceipt(c).catch(fail)
        }
      }
    } finally {
      clickLock.current = false
      setBusy(false)
    }
  }
  const send = (fork = false) => {
    if (
      cover ||
      !canWrite ||
      (fork && (!thread || conflict !== draftKey || !available)) ||
      !draft.trim() ||
      ((activeId || desktopBusy) && (!queueEnabled || fork)) ||
      unknown ||
      reading ||
      (!thread && !available)
    )
      return
    setFollow(true)
    log.current?.scrollToEnd({ animated: false })
    void run(
      thread?.id === 'cli'
        ? { type: 'codex.cli.run', payload: { text: draft } }
        : {
            type: 'codex.turn.start',
            payload: {
              threadId: thread?.id || '',
              text: draft,
              ...selection,
              ...(queueEnabled && !fork ? { queueIfBusy: true } : {}),
            },
          },
      (result) => {
        const target = selected.current
        if (!target || (target.id !== 'cli' && result.threadId !== target.id)) return
        setConflict('')
        if (fork) tell('消息已发到新分支，原会话保持不变。')
        const key = JSON.stringify([scope, target.id])
        setDrafts((old) => {
          const next = { ...old }
          delete next[key]
          return next
        })
        if (result.queued) {
          tell(
            result.usesThreadSettings
              ? '已排队，本条使用原会话的模型和思考强度。'
              : '已交给原会话队列，执行结果以会话记录为准。',
          )
          watchUntil.current = Date.now() + 900000
          setWatchQueue(true)
          setQueue((old) => [
            ...old.filter((q) => q.id !== result.queueId),
            { id: result.queueId, preview: draft.trim().slice(0, 80) },
          ])
          void history(target, undefined, true)
          return
        }
        selected.current = {
          ...target,
          attached: true,
          ...(!thread ? { title: draft.trim().slice(0, 60) } : {}),
        }
        choose(selected.current)
      },
      fork ? 'fork' : !thread ? 'new' : undefined,
    )
  }
  const disabled = locked
  function navigate(n: number) {
    if (busy || (n === 1 && !current.current)) return
    show('')
    setTab(n)
    if (n === 1 && available) void refresh()
  }
  function fresh() {
    if (busy) return
    clearThread()
    navigate(1)
  }
  const title = tab === 0 ? l.devices : tab === 4 ? l.settings : cover ? '' : thread?.title || ''
  const hint = cover
    ? status === 'invalid'
      ? '校验失败'
      : slow
        ? restoring
          ? '同步较慢'
          : '暂未连接'
        : '连接和权限'
    : activeId
      ? l.running
      : desktopBusy
        ? '电脑执行中'
        : info?.flags.write
          ? '工作区可写'
          : '只读沙箱'
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'web' ? undefined : 'padding'} style={s.root}>
      <View style={s.header}>
        {chat || (!ready && !device) || !!pair ? (
          <Tool
            icon={Menu}
            label={l.sessions}
            disabled={busy || !!pair || !seed}
            action={() => {
              show('sessions')
              if (available) void refresh()
            }}
          />
        ) : (
          <Tool icon={ArrowLeft} label="返回对话" action={() => navigate(1)} disabled={busy} />
        )}
        <View style={{ flex: 1, alignItems: 'center' }}>
          {!!title && (
            <Text numberOfLines={1} style={s.title}>
              {title}
            </Text>
          )}
        </View>
        {chat ? (
          <View style={[s.row, { gap: 0 }]}>
            {!cover && thread && thread.id !== 'cli' && (
              <Tool
                icon={RefreshCw}
                label="刷新对话"
                disabled={reading || busy}
                action={() => void history(thread)}
                size={18}
              />
            )}
            {!cover && thread && <Tool icon={SquarePen} label={l.newChat} disabled={busy} action={fresh} />}
          </View>
        ) : (
          <View style={s.pill}>
            <View style={[s.dot, ready && { backgroundColor: p.added }]} />
            <Text style={s.small}>{status === 'online' && !info ? '待授权' : statuses[status]}</Text>
          </View>
        )}
      </View>
      {picker && chat && !cover && canWrite && available && (
        <ModelPicker
          value={selection}
          models={modelList}
          error={modelError}
          loading={loadingModels}
          refresh={() => void fetchModels()}
          close={() => setPicker(false)}
          apply={(value) => {
            setPreferences((old) => ({ ...old, [scope]: value }))
            setPicker(false)
          }}
        />
      )}
      {panel !== '' && (
        <Drawer
          panel={panel}
          show={show}
          navigate={navigate}
          ready={ready}
          available={available}
          busy={busy}
          info={info}
          spaces={spaces}
          scope={scope}
          select={selectProject}
          threads={threads}
          chosen={thread}
          open={open}
          fresh={fresh}
          refresh={(more) => void refresh(current.current, more ? next : undefined)}
          loading={loading}
          more={!!next}
          active={active}
          pins={pins}
          pin={togglePin}
        />
      )}
      {!!notice && (!chat || !cover || status === 'invalid' || slow) && (
        <Pressable
          onPress={() => tell('')}
          style={[
            s.spread,
            { marginHorizontal: 20, padding: 12, borderRadius: 12, backgroundColor: '#392d21' },
          ]}
        >
          <Text style={[s.muted, { flex: 1, color: p.warm }]}>{notice}</Text>
          <Text style={s.p}>×</Text>
        </Pressable>
      )}
      <View style={{ flex: 1 }}>
        <MessageSurface ref={messageSurface} active={chat}>
          <ScrollView
            key={tab + ':' + scope + ':' + (thread?.id || '')}
            ref={log}
            style={{ flex: 1 }}
            scrollEventThrottle={100}
            onScroll={({ nativeEvent: n }) => {
              if (chat) setFollow(n.contentOffset.y + n.layoutMeasurement.height >= n.contentSize.height - 70)
            }}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={[
              s.page,
              chat && { paddingBottom: dockHeight + s.page.paddingBottom },
              chat && (cover || !thread) && { flexGrow: 1, justifyContent: 'center' },
            ]}
            onLayout={({ nativeEvent: n }) => {
              viewport.current = n.layout.height
              if (chat) setScrollable(contentHeight.current > viewport.current + 30)
              if (chat && follow) log.current?.scrollToEnd({ animated: false })
            }}
            onContentSizeChange={(_, height) => {
              contentHeight.current = height
              if (chat) setScrollable(height > viewport.current + 30)
              if (chat && follow) log.current?.scrollToEnd({ animated: false })
            }}
          >
            {tab === 0 ? (
              <View style={{ gap: 17 }}>
                <View style={s.spread}>
                  {!!devices.length && <Text style={s.h1}>我的电脑</Text>}
                  {!!devices.length && !pair && (
                    <Button
                      icon={Plus}
                      title="配对"
                      soft
                      action={() => {
                        disconnect()
                        setPair('add')
                      }}
                    />
                  )}
                </View>
                {(!devices.length || pair === 'add') && !pair.match(/scan|paste|pending/) && (
                  <Intro scan={() => void scan().catch(fail)} paste={() => setPair('paste')} />
                )}
                {pair === 'scan' && (
                  <CameraView
                    style={{ height: 290 }}
                    facing="back"
                    barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                    onBarcodeScanned={({ data }) => {
                      if (!scanner.current) {
                        scanner.current = true
                        importCode(data)
                      }
                    }}
                  />
                )}
                {pair === 'paste' && (
                  <View style={s.card}>
                    <Text style={s.title}>配对信息</Text>
                    <Field
                      value={code}
                      multiline
                      style={{ height: 130, textAlignVertical: 'top' }}
                      onChangeText={setCode}
                      placeholder="粘贴电脑端输出的完整 JSON"
                    />
                    <Button title="请求配对" disabled={!seed || !code} action={() => importCode(code)} />
                  </View>
                )}
                {pair === 'pending' && (
                  <View style={s.card}>
                    <Text style={s.title}>{status === 'online' ? '请在电脑上确认' : statuses[status]}</Text>
                    <Text style={s.muted}>
                      {device && routeLabel[device.mode]} · {device?.endpoint}
                    </Text>
                    <Text style={s.p}>核对下方手机指纹，再在电脑上确认授权。发送消息请选择操作员。</Text>
                    <Text selectable style={s.code}>
                      {self}
                    </Text>
                  </View>
                )}
                {!!pair && <Button title="取消配对" soft action={disconnect} />}
                {!pair && devices.length > 0 && (
                  <Text style={s.muted}>
                    点选要使用的入口。添加其他隧道时，点击「配对」扫描对应的二维码。最多保留最近 6 个入口。
                  </Text>
                )}
                {!pair &&
                  devices.map((d) => (
                    <Pressable
                      key={d.agent + d.mode + d.endpoint}
                      style={s.card}
                      onPress={() => {
                        if (!sameRoute(d, device) || !ready) connect(d)
                        setTab(1)
                      }}
                    >
                      <View style={s.row}>
                        <View style={s.icon}>
                          <Monitor size={24} color={green} />
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={s.title}>{d.name}</Text>
                          <Text style={s.muted}>
                            {routeLabel[d.mode]} ·{' '}
                            {sameRoute(d, device) && ready
                              ? modes[info!.mode] + ' · ' + roles[info!.role]
                              : '点击连接'}
                          </Text>
                        </View>
                        <ChevronRight size={18} color={sub} />
                      </View>
                      <Text style={s.code}>{d.endpoint}</Text>
                      <Text style={s.muted}>电脑指纹 · {fingerprint(d.agent)}</Text>
                    </Pressable>
                  ))}
                <View style={s.card}>
                  <View style={s.row}>
                    <LockKeyhole size={17} color={green} />
                    <Text style={s.label}>本机指纹</Text>
                  </View>
                  <Text selectable style={[s.code, { fontSize: 19, letterSpacing: 1 }]}>
                    {self}
                  </Text>
                  <Text style={s.muted}>
                    {Platform.OS === 'web'
                      ? 'Web 预览仅在此页面保留身份，刷新后需重新配对。'
                      : '首次连接时，确认电脑与这里显示的指纹一致。'}
                  </Text>
                </View>
              </View>
            ) : tab === 4 ? (
              <View style={{ gap: 14 }}>
                <View style={s.card}>
                  <Text style={s.title}>{device?.name || '尚未选择电脑'}</Text>
                  <Text selectable style={s.code}>
                    {device
                      ? routeLabel[device.mode] + ' · ' + device.endpoint
                      : '扫码获取局域网或穿透隧道地址'}
                  </Text>
                  {info && (
                    <>
                      <Text style={s.p}>
                        {modes[info.mode]} · {roles[info.role]}
                      </Text>
                      <Text style={s.muted}>
                        {info.flags.write ? '工作区可写' : '只读沙箱'} ·{' '}
                        {info.flags.history ? '包括同目录历史' : '仅远程会话'}
                        {info.flags.queue ? ' · 原会话排队已开启' : ''}
                      </Text>
                    </>
                  )}
                  {device && (
                    <>
                      <Button soft title="断开连接" action={pauseConnection} />
                      <Button
                        danger
                        title="移除此入口"
                        action={() => {
                          const remaining = devices.filter((v) => !sameRoute(v, device))
                          if (!remaining.some((v) => v.agent === device.agent)) storeBookmark(device.agent)
                          remember(remaining)
                          pauseConnection()
                        }}
                      />
                      <Text style={s.muted}>
                        打开应用时会自动连接上次使用的入口。手动断开后暂停自动连接，重新选择电脑连接成功后恢复。
                      </Text>
                    </>
                  )}
                </View>
                {canWrite && info?.flags.files && Platform.OS !== 'web' && (
                  <View style={s.card}>
                    <Text style={s.title}>下载文件 · {space?.name}</Text>
                    <Field value={path} onChangeText={setPath} placeholder="exports 目录内的相对路径" />
                    <Button
                      soft
                      title="校验并保存"
                      disabled={disabled || !path}
                      action={() =>
                        void run(
                          { type: 'workspace.file.get', payload: { path } },
                          (r) => void share(current.current!, r).catch(fail),
                        )
                      }
                    />
                  </View>
                )}
                {device && !pair && devices.some((item) => item.agent === device.agent) && (
                  <View style={s.card}>
                    <Text style={s.title}>使用其他隧道</Text>
                    <Text style={s.muted}>
                      填写你自己的 HTTPS 或 WSS
                      入口。请将它转发到这台电脑的隧道模式端口。验证电脑身份并同步成功后才会保存。
                    </Text>
                    <Field
                      accessibilityLabel="隧道入口地址"
                      keyboardType="url"
                      value={tunnel}
                      onChangeText={setTunnel}
                      placeholder="https://home.example.com/ws"
                    />
                    <Button
                      title="连接并保存入口"
                      disabled={!tunnel.trim()}
                      action={() => {
                        try {
                          const endpoint = tunnelEndpoint(tunnel)
                          connect({ ...device, mode: 'tunnel', endpoint })
                        } catch (e) {
                          fail(e)
                        }
                      }}
                    />
                  </View>
                )}
              </View>
            ) : cover || !thread ? (
              <View style={{ gap: 18, paddingBottom: 12 }}>
                <Brand />
                {!cover && !available && (
                  <Text style={[s.muted, { textAlign: 'center' }]}>{modes[info!.mode]}</Text>
                )}
              </View>
            ) : (
              <>
                {!!before && (
                  <Button
                    soft
                    disabled={reading}
                    title="更早的记录"
                    action={() => void history(thread, before)}
                  />
                )}
                {!messages.length && (
                  <View style={{ gap: 10, paddingVertical: 20 }}>
                    <Text style={s.title}>
                      {reading
                        ? '读取会话中…'
                        : activeId
                          ? 'Codex 正在处理…'
                          : canWrite
                            ? '开始对话'
                            : '暂无消息'}
                    </Text>
                    <Text style={s.muted}>
                      {space?.path || space?.name} · {modes[info!.mode]}
                    </Text>
                    {canWrite && !info!.flags.write && (
                      <Text style={s.muted}>
                        可以直接提问。修改项目文件需要在电脑上开启「允许写入项目」。
                      </Text>
                    )}
                  </View>
                )}
                <ThreadContext.Provider
                  value={{
                    client: current.current,
                    threadId: thread.id,
                    enabled: !!(canWrite && info?.flags.attachments),
                    freeze: () => setFollow(false),
                  }}
                >
                  <Timeline
                    key={thread.id + ':' + canWrite + ':' + !!info?.flags.attachments}
                    rows={messages}
                    freeze={() => setFollow(false)}
                  />
                </ThreadContext.Provider>
                {canWrite && !activeId && !desktopBusy && thread.id !== 'cli' && !!messages.length && (
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    style={{ paddingVertical: 10, alignSelf: 'center' }}
                    onPress={() =>
                      void run({ type: 'codex.thread.fork', payload: { threadId: thread.id } }, (r) =>
                        open(r.thread),
                      )
                    }
                  >
                    <Text style={s.label}>从这里创建分支</Text>
                  </Pressable>
                )}
              </>
            )}
          </ScrollView>
        </MessageSurface>
        {chat && (
          <ChatDock
            target={messageSurface}
            onHeight={setDockHeight}
            showLatest={!cover && scrollable && !follow && !!messages.length}
            onLatest={() => {
              setFollow(true)
              log.current?.scrollToEnd({ animated: true })
            }}
          >
            {!keyboard && (
              <View style={[s.row, { gap: 8, paddingHorizontal: 6, minHeight: 39 }]}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={l.chooseDevice}
                  onPress={() => navigate(0)}
                  style={[s.row, { gap: 4, flexShrink: 1, minHeight: 38, maxWidth: '33%' }]}
                >
                  <Monitor size={16} color={ink} />
                  <Text style={[s.small, { color: ink, flexShrink: 1 }]} numberOfLines={1}>
                    {info?.name || device?.name.split(' · ')[0] || '电脑'}
                  </Text>
                  <ChevronDown size={13} color={sub} />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={l.chooseSpace}
                  disabled={busy || !ready}
                  onPress={() => show('spaces')}
                  style={[s.row, { flex: 1, gap: 4, minHeight: 38 }]}
                >
                  <Folder size={16} color={ink} />
                  <Text style={[s.small, { color: ink, flexShrink: 1 }]} numberOfLines={1}>
                    {space?.name || lastSpace || '工作区'}
                  </Text>
                  <ChevronDown size={13} color={sub} />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="连接和权限"
                  onPress={() => navigate(4)}
                  style={s.pill}
                >
                  <Text style={[s.small, !cover && !!activeId && { color: green }]}>{hint}</Text>
                  <ChevronDown color={sub} size={13} />
                </Pressable>
              </View>
            )}
            {!cover && !canWrite ? (
              <Text style={[s.muted, { padding: 10 }]}>{roleHint}</Text>
            ) : !cover && unknown ? (
              <Button
                danger
                title="已核对记录，解除发送锁定"
                action={() => {
                  const c = current.current
                  if (c)
                    void save(receiptKey(c), '')
                      .then(() => {
                        if (c === current.current) setUnknown(false)
                      })
                      .catch(fail)
                }}
              />
            ) : !cover && !available && thread?.id !== 'cli' ? (
              <Text style={s.muted}>
                {info!.mode === 'cli' ? '请在侧栏选择 CLI 单次任务。' : '等待电脑端 Codex 重新连接…'}
              </Text>
            ) : (
              <>
                {!cover && !keyboard && queueEnabled && queue.length > 0 && (
                  <View style={{ paddingHorizontal: 6, gap: 3 }}>
                    <Text style={s.label}>原会话已排队 · {queue.length} 条</Text>
                    <Text numberOfLines={1} style={s.muted}>
                      {queue[0].preview}
                    </Text>
                    <Text style={s.small}>
                      本轮结束或会话恢复后处理。若一直等待，请在电脑重新打开该会话。
                    </Text>
                  </View>
                )}
                {cover ? null : thread && conflict === draftKey && !desktopBusy && !activeId ? (
                  <View style={[s.spread, { paddingHorizontal: 4 }]}>
                    <Text style={[s.muted, { flex: 1, color: p.warm }]}>
                      电脑占用原会话，消息未发出。可在电脑开启「原会话排队」，或改用分支。
                    </Text>
                    <Button
                      soft
                      title="在分支中发送"
                      disabled={disabled || !draft.trim() || reading}
                      action={() => send(true)}
                    />
                  </View>
                ) : queueEnabled ? (
                  <Text style={s.small}>排队消息沿用原会话的模型、强度和权限。</Text>
                ) : (
                  thread &&
                  !thread.attached &&
                  !desktopBusy &&
                  !activeId && <Text style={s.muted}>发送前请确认电脑端已停止处理此会话。</Text>
                )}
                <View style={s.composer}>
                  <Field
                    accessibilityLabel="发给 Codex"
                    value={cover ? '' : draft}
                    onChangeText={edit}
                    readOnly={locked}
                    showSoftInputOnFocus
                    submitBehavior="newline"
                    onFocus={() => {
                      if (follow) log.current?.scrollToEnd({ animated: false })
                    }}
                    maxLength={16000}
                    multiline
                    style={{
                      maxHeight: keyboard ? 88 : 118,
                      minHeight: keyboard ? 46 : 58,
                      textAlignVertical: 'top',
                      paddingHorizontal: 4,
                      paddingTop: 13,
                      fontSize: 16,
                      backgroundColor: 'transparent',
                    }}
                    placeholder={
                      cover
                        ? '描述你想让 Codex 完成的任务…'
                        : thread?.id === 'cli'
                          ? '输入任务…'
                          : thread
                            ? l.placeholder
                            : '描述你想让 Codex 完成的任务…'
                    }
                  />
                  <View style={s.spread}>
                    <View style={{ backgroundColor: p.chip, borderRadius: 20 }}>
                      <Tool icon={Plus} label="快捷操作" disabled={locked} action={() => show('tools')} />
                    </View>
                    {(cover || thread?.id !== 'cli') && (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="模型与思考强度"
                        disabled={locked}
                        onPress={() => {
                          if (!info?.modelSelection) return tell('请更新电脑插件至 0.4.5 或以上。')
                          Keyboard.dismiss()
                          setPicker(true)
                          void fetchModels()
                        }}
                        style={[s.row, { flex: 1, gap: 5, minHeight: 40 }]}
                      >
                        <SlidersHorizontal size={15} color={sub} />
                        <Text style={[s.muted, { flexShrink: 1, color: ink }]} numberOfLines={1}>
                          {selectedModel?.name || selection.model || '会话设置'}
                        </Text>
                        {!!selection.effort && <Text style={s.label}>{intensity(selection.effort)}</Text>}
                        <ChevronDown color={sub} size={13} />
                      </Pressable>
                    )}
                    <View style={[s.row, { gap: 5 }]}>
                      {!cover && (busy || (queueEnabled && (desktopBusy || activeId))) && (
                        <Text style={s.small} numberOfLines={1}>
                          {busy
                            ? l.sending
                            : queueEnabled && (desktopBusy || activeId)
                              ? '排队发送'
                              : desktopBusy
                                ? '等待电脑完成'
                                : activeId
                                  ? l.running
                                  : 'Codex'}
                        </Text>
                      )}
                      {!cover && activeId && thread && (
                        <Tool
                          icon={Square}
                          label="停止任务"
                          disabled={disabled || thread.id === 'cli'}
                          color={red}
                          action={() =>
                            void run({
                              type: 'codex.turn.interrupt',
                              payload: { threadId: thread.id, turnId: activeId },
                            })
                          }
                        />
                      )}
                      {(cover || !activeId || queueEnabled) && (
                        <Tool
                          icon={ArrowUp}
                          label={l.send}
                          filled
                          disabled={disabled || !draft.trim() || reading || (desktopBusy && !queueEnabled)}
                          action={() => send()}
                        />
                      )}
                    </View>
                  </View>
                </View>
              </>
            )}
          </ChatDock>
        )}
      </View>
    </KeyboardAvoidingView>
  )
}
