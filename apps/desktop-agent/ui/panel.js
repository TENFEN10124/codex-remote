'use strict'
const $ = (id) => document.getElementById(id)
const txt = (id, t) => {
  $(id).textContent = t
}
const show = (id, v) => {
  $(id).hidden = !v
}
const on = (id, f) => {
  $(id).onclick = f
}
const make = (tag, content, cls) => {
  const el = document.createElement(tag)
  if (content) el.textContent = content
  if (cls) el.className = cls
  return el
}
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg',
    svg = document.createElementNS(ns, 'svg'),
    use = document.createElementNS(ns, 'use')
  use.setAttribute('href', '#' + name)
  svg.append(use)
  return svg
}
const roles = { viewer: '只读', operator: '操作员', reviewer: '操作员', admin: '操作员' }
const modes = { lan: '局域网直连', tunnel: '自选隧道' }
const runtime = { standalone: '独立服务', managed: '托管服务', offline: '正在重连', stopped: '未启动' }
const flags = {
  write: 'write',
  history: 'historyFlag',
  queue: 'queueFlag',
  files: 'files',
  attachments: 'attachments',
}
const panelKey = location.hash.slice(1) || sessionStorage.getItem('panel')
history.replaceState(null, '', location.pathname)
if (panelKey) sessionStorage.setItem('panel', panelKey)
let catalog = { paths: [], skipped: 0, failed: false }
let state,
  mode,
  pending = '',
  thenPair = false,
  pairAfterSave = false,
  confirmAction,
  lastLists,
  timer,
  exiting = false
const ws = new WebSocket('ws://' + location.host + '/panel')
function notice(message, bad = false) {
  clearTimeout(timer)
  const toast = $('toast')
  ;(document.querySelector('dialog[open]') || document.body).append(toast)
  toast.className = bad ? 'error' : ''
  toast.textContent = message
  toast.hidden = false
  timer = setTimeout(() => (toast.hidden = true), 4000)
}
function send(op, input = {}) {
  if (ws.readyState !== 1 || !state) return notice('面板已断开，请重新打开', true)
  if (pending) return
  pending = op
  $('projectSelect').disabled = true
  ws.send(JSON.stringify({ op, ...input }))
  document.querySelectorAll('button').forEach((b) => (b.disabled = true))
  if (op === 'start') txt('toggle', '正在启动…')
  if (op === 'pair') {
    show('image', false)
    show('expired', true)
    txt('expired', '正在生成二维码…')
  }
}
function badge(id, label, status = '') {
  txt(id, label)
  $(id).className = (id === 'runtimeBadge' ? 'badge ' : 'status ') + status
}
function ago(stamp) {
  const n = Math.max(0, Math.floor((Date.now() - stamp) / 60000))
  return n < 1
    ? '刚刚'
    : n < 60
      ? n + ' 分钟前'
      : n < 1440
        ? Math.floor(n / 60) + ' 小时前'
        : Math.floor(n / 1440) + ' 天前'
}
function row(d, kind) {
  const el = make('div', null, 'person'),
    info = make('div'),
    title = make('div')
  title.append(make('strong', d.code))
  const label =
    kind === 'removed'
      ? '解绑于 ' + new Date(d.stamp).toLocaleString('zh-CN', { hour12: false })
      : [roles[d.role], modes[d.mode], !d.online && d.stamp ? ago(d.stamp) : ''].filter(Boolean).join(' · ')
  title.append(make('small', label))
  info.append(icon('phone'), title)
  el.append(info)
  if (kind !== 'removed') {
    const side = make('div')
    side.append(make('span', d.online ? '在线' : '离线', d.online ? 'status ok' : 'status'))
    if (kind === 'device') {
      const btn = make('button', '解绑', 'quiet')
      btn.onclick = () =>
        ask(
          '解绑设备？',
          '设备 ' + d.code + ' 将失去当前项目所有入口的访问权限。如需恢复，请重新扫码。',
          '解绑',
          () => send('revoke', { code: d.code }),
        )
      const role = make('button', '改权限', 'quiet blue')
      role.onclick = () => {
        txt('roleCode', d.code + ' · 当前为' + roles[d.role])
        $('newRole').value = ['reviewer', 'admin'].includes(d.role) ? 'operator' : d.role
        on('applyRole', () => {
          if (!$('newRole').value) return notice('请选择设备权限', true)
          send('role', { code: d.code, role: $('newRole').value })
        })
        $('editRole').showModal()
      }
      side.append(role, btn)
    }
    el.append(side)
  }
  return el
}
function lists(s) {
  const signature = JSON.stringify([
    s.devices,
    s.removed,
    s.devices.map((d) => !d.online && d.stamp && ago(d.stamp)),
  ])
  if (lastLists === signature) return
  lastLists = signature
  txt('total', s.devices.length + ' 台')
  txt('pairedCount', s.devices.length + ' 台')
  txt('removedCount', s.removed.length)
  show('empty', !s.devices.length)
  $('deviceList').replaceChildren(...s.devices.map((d) => row(d, 'device')))
  $('pairedList').replaceChildren(...s.devices.map((d) => row(d, 'brief')))
  if (!s.devices.length) $('pairedList').append(make('p', '暂无已配对设备'))
  $('removed').replaceChildren(...s.removed.map((d) => row(d, 'removed')))
  if (!s.removed.length) $('removed').append(make('p', '暂无解绑记录'))
}
function countdown() {
  if (!state || !$('pairing').open || pending === 'pair') return
  const seconds = Math.max(0, Math.ceil((state.expires - Date.now()) / 1000))
  txt(
    'countdown',
    seconds
      ? '剩余 ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + '  ·  仅限本人扫码'
      : '配对码已失效',
  )
  if (!seconds) {
    show('image', false)
    show('expired', true)
    txt('expired', '请刷新二维码')
    show('candidate', false)
    show('waiting', false)
  }
}
setInterval(countdown, 500)
function routes() {
  const s = state
  const items = s.endpoints.map((address, i) => {
    const b = make('button', modes[s.config.mode] + (s.endpoints.length > 1 ? ' ' + (i + 1) : ''), 'route')
    b.prepend(icon(s.config.mode === 'lan' ? 'lan' : 'link'))
    b.append(make('small', address))
    b.setAttribute('aria-pressed', String(s.index === i))
    b.onclick = () => {
      if (state.index !== i) send('pair', { index: i })
    }
    return b
  })
  $('routes').replaceChildren(...items)
  txt(
    'routeHint',
    s.config.mode === 'lan'
      ? '手机与电脑需在同一局域网子网。'
      : '请保持当前隧道开启。切换入口后，原二维码随即失效。',
  )
}
function sharing(workspace, config) {
  return [
    ...new Set([workspace, ...config.extra, ...(config.autoProjects ? catalog.paths : [])].filter(Boolean)),
  ]
}
function manualPaths() {
  return $('extra')
    .value.split(/\r?\n/)
    .map((x) => x.trim().replace(/^"(.+)"$/, '$1'))
    .filter(Boolean)
}
function projectLabel(path) {
  const name = catalog.names?.[path]
  return name && name !== path.split(/[\\/]/).pop() ? name + ' · ' + path : path
}
function projectList() {
  const primary = $('workspace').value
  const fixed = new Set(manualPaths())
  const auto = $('autoProjects').checked
  const { paths, skipped, failed } = catalog
  txt(
    'projectSummary',
    state.syncError ||
      (failed
        ? '暂时无法读取 Codex 项目库，请重新识别'
        : '识别到 ' +
          paths.length +
          ' 个本机项目' +
          (skipped ? '，已跳过 ' + skipped + ' 个不可用目录' : '')),
  )
  $('projectList').replaceChildren(
    ...paths.map((path) => {
      const row = make('li')
      const tag = path === primary ? '主目录' : fixed.has(path) ? '固定共享' : auto ? '自动共享' : '未共享'
      row.append(make('span', projectLabel(path)), make('small', tag, tag === '未共享' ? '' : 'included'))
      return row
    }),
  )
}
function projectOptions(custom = false) {
  const primary = $('workspace').value
  const paths = [...new Set([state.workspace, ...catalog.paths].filter(Boolean))]
  const select = $('projectSelect')
  select.replaceChildren(...paths.map((p) => new Option(projectLabel(p), p)), new Option('自定义目录…', ''))
  if (!primary && paths.length && !custom) {
    const prompt = new Option('请选择主工作目录', 'choose')
    prompt.disabled = true
    select.prepend(prompt)
    select.value = 'choose'
  } else select.value = custom ? '' : primary
  show('customProject', select.value === '')
  projectList()
}
function render(s) {
  const prev = state
  state = s
  const c = s.config,
    lan = c.mode === 'lan'
  const all = sharing(s.workspace, c)
  const count = s.sharedCount ?? all.length
  txt(
    'path',
    s.workspace
      ? projectLabel(s.workspace) +
          (count > 1 ? ' · 共 ' + count + ' 个工作区' : '') +
          (c.autoProjects ? (catalog.failed || s.syncError ? ' · 同步异常' : ' · 自动同步') : '')
      : '请在连接设置中选择项目目录',
  )
  $('path').title = all.map(projectLabel).join('\n')
  txt('host', s.host)
  txt('platform', s.platform)
  txt('version', 'v' + s.version)
  badge(
    'runtimeBadge',
    s.waiting
      ? '正在重试'
      : s.active
        ? s.connected
          ? '已连接'
          : s.devices.length
            ? '等待手机重连'
            : '监听中'
        : '未启动',
    s.active ? 'ok' : '',
  )
  txt(
    'reconnect',
    s.startError
      ? s.startError + ' · 5 秒后重试'
      : !c.autoStart
        ? '已关闭'
        : !s.devices.length
          ? '配对后生效'
          : s.background && s.active
            ? '后台运行 · ' + s.connected + ' 台在线'
            : '随 Codex 启动',
  )
  $('pair').disabled = !!pending || s.waiting
  $('add').disabled = !!pending || s.waiting
  badge('runtime', runtime[s.runtime], s.runtime === 'offline' ? 'bad' : s.active ? 'ok' : '')
  $('runtime').title = s.codex
  txt('mode', modes[c.mode])
  txt('addressTitle', lan ? '局域网地址' : '隧道入口')
  txt(
    'address',
    lan
      ? s.ips.includes(c.lan)
        ? c.lan
        : '待选择网卡'
      : (c.tunnels[s.index] || c.tunnels[0] || '待填写') +
          (c.tunnels.length > 1 ? ' 等 ' + c.tunnels.length + ' 个' : ''),
  )
  txt('port', c.port)
  txt(
    'access',
    (s.flags.write ? '工作区可写' : '只读沙箱') +
      (s.flags.queue ? ' · 允许原会话排队' : '') +
      (s.flags.attachments ? ' · 会话附件已开放' : ''),
  )
  const label = s.active || s.waiting ? '停止服务' : '启动服务'
  if (!pending && $('toggle').textContent !== label) $('toggle').replaceChildren(icon('power'), label)
  $('toggle').className = s.active || s.waiting ? 'danger' : ''
  $('pair').querySelector('span').textContent = s.active ? '扫码配对' : '启动并配对'
  lists(s)
  if (s.candidate !== prev?.candidate) $('role').value = 'operator'
  show('waiting', !s.candidate && s.expires)
  show('candidate', !!s.candidate)
  txt('fingerprint', s.candidate)
  countdown()
}
function choose(m) {
  mode = m
  $('chooseLan').setAttribute('aria-pressed', String(m === 'lan'))
  $('chooseTunnel').setAttribute('aria-pressed', String(m === 'tunnel'))
  show('lanFields', m === 'lan')
  show('tunnelFields', m === 'tunnel')
  $('ip').required = m === 'lan'
  $('tunnels').required = m === 'tunnel'
}
function target() {
  txt('target', '127.0.0.1:' + ($('portInput').value || '端口'))
}
function settings(next = '', focus = 'projectSelect') {
  if (!state || pending) return
  pairAfterSave = next
  const c = state.config
  $('workspace').value = state.workspace
  $('extra').value = c.extra.join('\n')
  $('autoProjects').checked = c.autoProjects
  $('autoStart').checked = c.autoStart
  $('manual').open = !!c.extra.length
  projectOptions()
  $('portInput').value = c.port
  $('ip').replaceChildren(
    new Option(state.ips.length ? '请选择网卡' : '未检测到局域网网卡', ''),
    ...state.ips.map((ip) => new Option(ip, ip)),
  )
  $('ip').value = state.ips.includes(c.lan) ? c.lan : ''
  $('tunnels').value = c.tunnels.join('\n')
  for (const [key, id] of Object.entries(flags)) $(id).checked = state.flags[key]
  choose(c.mode)
  target()
  txt('save', next === 'pair' ? '保存并启动配对' : next === 'start' ? '保存并启动' : '保存设置')
  show('locked', state.active || state.waiting)
  $('config')
    .querySelectorAll('input,select,textarea,#save,#loadProject,.segments button')
    .forEach((el) => (el.disabled = state.active || state.waiting))
  $('advanced').open = Object.values(state.flags).some(Boolean)
  if (!$('config').open) $('config').showModal()
  if (!state.active && !state.waiting) $(focus).focus()
  if (focus === 'projectSelect' && !state.active) send('scan', { automatic: true })
}
function ask(title, body, action, cb) {
  txt('question', title)
  txt('explain', body)
  txt('yes', action)
  confirmAction = cb
  $('confirm').showModal()
}
function begin(pair) {
  if (!state || pending) return
  if (state.active || state.waiting) {
    if (pair && state.waiting) return
    if (pair) send('pair', { index: state.index })
    else
      ask(
        '停止连接服务？',
        '手机将断开连接并取消本次重连。已保存的授权会保留，自动连接将在下次启动 Codex 时恢复。',
        '停止服务',
        () => send('stop'),
      )
    return
  }
  const c = state.config
  if (!state.workspace || (c.mode === 'lan' ? !state.ips.includes(c.lan) : !c.tunnels.length))
    return settings(pair ? 'pair' : 'start')
  thenPair = pair
  send('start')
}
on('scan', () => send('scan'))
$('autoProjects').onchange = projectList
$('extra').oninput = projectList
$('projectSelect').onchange = () => {
  const workspace = $('projectSelect').value
  if (workspace) return send('load', { workspace })
  show('customProject', true)
  $('workspace').value = ''
  $('workspace').oninput()
  $('workspace').focus()
}
on('loadProject', () => {
  const workspace = $('workspace')
    .value.trim()
    .replace(/^"(.+)"$/, '$1')
  if (!workspace) return notice('请先填写主工作目录', true)
  send('load', { workspace })
})
on('settings', () => settings())
on('portEdit', () => settings('', 'portInput'))
on('toggle', () => begin(false))
on('pair', () => begin(true))
on('add', () => begin(true))
on('chooseLan', () => choose('lan'))
on('chooseTunnel', () => choose('tunnel'))
$('portInput').oninput = target
$('workspace').oninput = () => {
  $('extra').value = ''
  $('autoProjects').checked = true
  $('autoStart').checked = true
  projectList()
  for (const id of Object.values(flags)) $(id).checked = true
}
$('form').onsubmit = (e) => {
  e.preventDefault()
  if (state.active) return
  if (!$('workspace').value.trim()) return notice('请先选择主工作目录', true)
  const permissions = Object.fromEntries(Object.entries(flags).map(([key, id]) => [key, $(id).checked]))
  const config = {
    mode,
    autoProjects: $('autoProjects').checked,
    autoStart: $('autoStart').checked,
    extra: manualPaths(),
    lan: $('ip').value,
    port: Number($('portInput').value),
    tunnels:
      mode === 'lan'
        ? state.config.tunnels
        : $('tunnels')
            .value.split(/\r?\n/)
            .map((x) => x.trim())
            .filter(Boolean),
  }
  const submit = () =>
    send('save', {
      config,
      workspace: $('workspace')
        .value.trim()
        .replace(/^"(.+)"$/, '$1'),
      flags: permissions,
    })
  if (
    (config.extra.length || config.autoProjects) &&
    (config.autoProjects !== state.config.autoProjects ||
      JSON.stringify(config.extra) !== JSON.stringify(state.config.extra) ||
      Object.keys(flags).some((k) => permissions[k] && !state.flags[k]))
  ) {
    ask(
      '确认共享这些目录？',
      '主目录已配对的所有设备都将按各自角色访问下列目录。工作区权限适用于全部目录。' +
        (config.autoProjects ? '以后在 Codex 添加的本机项目也将自动共享。' : '') +
        '\n\n' +
        sharing($('workspace').value, config).join('\n'),
      '确认保存',
      submit,
    )
  } else submit()
}
on('exit', () => ask('退出控制台？', '将关闭本机配置面板和本次启动的连接服务。', '退出', () => send('exit')))
on('yes', () => {
  $('confirm').close()
  confirmAction()
})
on('renew', () => send('pair', { index: state.index }))
on('allow', () => send('allow', { role: $('role').value, code: state.candidate }))
on('reject', () => send('cancel'))
document.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => b.closest('dialog').close()))
document.querySelectorAll('dialog').forEach(
  (d) =>
    (d.oncancel = (e) => {
      if (pending) e.preventDefault()
    }),
)
$('pairing').onclose = () => {
  $('image').removeAttribute('src')
  if (state?.expires && !exiting && ws.readyState === 1) send('cancel')
}
ws.onopen = () => ws.send(panelKey || '')
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  const previousOp = pending
  if (m.done || m.error) {
    pending = ''
    $('projectSelect').disabled = !!m.state?.active || !!m.state?.waiting
    document.querySelectorAll('button').forEach((b) => (b.disabled = false))
  }
  const changed = m.catalog && JSON.stringify(catalog) !== JSON.stringify(m.catalog)
  if (m.catalog) catalog = m.catalog
  if (m.state) {
    badge('panelBadge', '本机面板在线', 'ok')
    render(m.state)
    if (m.openSettings) settings()
    else if ((changed || m.state.syncError || m.done === 'scan') && $('config').open)
      projectOptions($('projectSelect').value === '')
    if ((m.state.active || m.state.waiting) && $('config').open) {
      for (const id of ['loadProject', 'save', 'chooseLan', 'chooseTunnel']) $(id).disabled = true
    }
  }
  if (m.error) {
    thenPair = false
    if ($('projectSelect').value && previousOp === 'load') projectOptions()
    notice(m.error, true)
    return
  }
  switch (m.done) {
    case 'scan':
      if (!m.automatic)
        notice(
          catalog.failed ? '无法读取项目库' : '已识别 ' + catalog.paths.length + ' 个本机项目',
          catalog.failed,
        )
      break
    case 'load':
      settings(pairAfterSave, 'portInput')
      notice('已载入项目和已保存的权限')
      break
    case 'save':
      $('config').close()
      if (pairAfterSave) begin(pairAfterSave === 'pair')
      else notice('设置已保存')
      break
    case 'start':
      if (thenPair) send('pair', { index: 0 })
      else notice('连接服务已启动')
      thenPair = false
      break
    case 'pair':
      routes()
      $('image').src = m.qr
      show('image', true)
      show('expired', false)
      if (!$('pairing').open) $('pairing').showModal()
      countdown()
      break
    case 'allow':
      $('pairing').close()
      notice('已授权，设备已加入列表')
      break
    case 'role':
      $('editRole').close()
      notice('设备权限已更新')
      break
    case 'revoke':
      notice('已解除设备授权')
      break
    case 'cancel':
      $('pairing').close()
      break
    case 'stop':
      notice('连接服务已停止')
      break
    case 'exit':
      exiting = true
      break
  }
}
ws.onclose = () => {
  exiting = true
  sessionStorage.removeItem('panel')
  document.querySelectorAll('dialog[open]').forEach((d) => d.close())
  badge('panelBadge', '面板已关闭')
  const card = make('section', null, 'card')
  card.append(
    make('h2', '本机面板已断开', 'cardtop'),
    make('p', '可以关闭此页面。如需继续，请从 Codex Remote 重新打开配置面板。'),
  )
  document.querySelector('main').replaceChildren(card)
  $('exit').hidden = true
}
