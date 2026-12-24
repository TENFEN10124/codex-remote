// This MCP server exposes the control panel launcher only. It never gets the panel URL or project data.
const extension = { 'openai/settings': { readTool: 'settings_read', updateTool: 'settings_update' } }
const empty = { type: 'object', properties: {}, additionalProperties: false }
const cache = { ttlMs: 0, cacheScope: 'private' }
const appOnly = { ui: { visibility: ['app'] } }
const tools = [
  {
    name: 'settings_read',
    title: '读取配置入口',
    description: '读取 Codex Remote 的设置按钮，不启动面板。',
    annotations: { readOnlyHint: true },
    _meta: appOnly,
    inputSchema: empty,
    outputSchema: {
      type: 'object',
      properties: {
        schema: { type: 'object' },
        values: { type: 'object' },
        layout: { type: 'array', items: { type: 'object' } },
      },
      required: ['schema', 'values', 'layout'],
    },
  },
  {
    name: 'settings_update',
    title: '更新设置',
    description: '此页仅有启动按钮，连接设置在本机面板中保存。',
    _meta: appOnly,
    inputSchema: { ...empty, properties: { set: empty }, required: ['set'] },
    outputSchema: { type: 'object', properties: { values: { type: 'object' } }, required: ['values'] },
  },
  {
    name: 'open_config',
    title: '打开配置',
    description: '在本机默认浏览器中打开 Codex Remote 连接设置。',
    annotations: { title: '打开配置', destructiveHint: false, openWorldHint: false },
    _meta: appOnly,
    inputSchema: empty,
  },
]
const page = {
  schema: { type: 'object', properties: {} },
  values: {},
  layout: [
    {
      kind: 'group',
      title: '连接设置',
      items: [
        { kind: 'tool', tool: 'open_config', description: '自动识别 Codex 项目，配置直连、扫码配对和管理设备。' },
      ],
    },
  ],
}
function object(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === 'object' && !Array.isArray(x)
}
export async function respond(request: unknown, version: string, launch: () => Promise<void>) {
  if (!object(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string')
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } }
  const { method, id, params } = request
  if (typeof id !== 'number' && typeof id !== 'string') return
  const result = (data: object) => ({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...data } })
  const error = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } })
  const invalid = () => error(-32602, 'Invalid tool or arguments')
  const serverInfo = { name: 'codex-remote-settings', title: 'Codex Remote', version }
  switch (method) {
    case 'server/discover':
      return result({
        ...cache,
        supportedVersions: ['2026-07-28'],
        capabilities: { tools: {}, extensions: extension },
        _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
      })
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2025-11-25',
          serverInfo,
          capabilities: { tools: {}, experimental: extension },
        },
      }
    case 'ping':
      return result({})
    case 'tools/list':
      return result({ ...cache, tools })
    case 'resources/list':
      return result({ ...cache, resources: [] })
    case 'resources/templates/list':
      return result({ ...cache, resourceTemplates: [] })
    case 'tools/call': {
      if (!object(params)) return invalid()
      const args = params.arguments === undefined ? {} : params.arguments
      if (!object(args)) return invalid()
      if (params.name === 'settings_update') {
        if (Object.keys(args).length !== 1 || !object(args.set) || Object.keys(args.set).length)
          return invalid()
        return result({ content: [], structuredContent: { values: {} } })
      }
      if (Object.keys(args).length) return invalid()
      if (params.name === 'settings_read') return result({ content: [], structuredContent: page })
      if (params.name !== 'open_config') return invalid()
      try {
        await launch()
        return result({
          content: [{ type: 'text', text: '已打开连接设置。已自动识别项目，可在浏览器中管理连接和设备。' }],
        })
      } catch {
        return result({
          isError: true,
          content: [
            {
              type: 'text',
              text: '无法打开配置。请使用普通 Windows 用户检查默认浏览器，或双击 Panel.cmd 查看提示。',
            },
          ],
        })
      }
    }
    default:
      return error(-32601, 'Method not found')
  }
}
