# 架构与协议 v2

设计参考 [WNLUO/dsh-mobile-plugin 的该次提交](https://github.com/WNLUO/dsh-mobile-plugin/tree/f3ffcec0a5a6f8cc21a399de4bc4a14e48972929)，重点借鉴线路与业务解耦、配对邀请和客户端投递回执设计。独立实现 Codex 适配层与消息格式，不兼容 DSH 客户端。

| 模块 | 位置 | 职责 |
| --- | --- | --- |
| Codex 插件 | plugins/codex-remote | 本地市场、技能、打包的诊断及启动入口 |
| 运行时 | packages/codex-adapter | DesktopAdapter 代理已存在的托管接口，AppServerAdapter 启动独立 stdio，CliAdapter 运行临时任务 |
| Windows Agent | apps/desktop-agent | 授权、回执、工作区策略、生命周期、投影事件 |
| 传输及加密 | packages/protocol 和 packages/crypto | 请求白名单、设备身份、连接状态、加密和重连 |
| 直连服务 | packages/protocol/direct.ts | 监听指定网卡或回环地址、管理设备连接和临时文件块 |
| 手机端 | apps/mobile | 独立 Expo 客户端与同源代码的 Web 预览 |

## 占用时追加消息

电脑开启本次运行选项「原会话排队」或 --queue 后才请求实验性队列接口。手机仅在服务端支持时为已有对话添加 queueIfBusy。仅在启动任务前检查到忙碌或恢复被明确拒绝时，校验工作区与设备权限，调用 thread/queue/add。用消息 ID、会话 ID 和队列 ID 确认回执。同一设备重复提交相同 ID 时复用回执。未收到 turn/start 回复时不会再入队。thread/queue/list 只返回本设备在此目录收到过回执的队列项摘要，最多检查队列前 100 条。插件不强制中断、重排或启动其他消息。

## 消息路径

1. 手机通过一个 WebSocket 直接连接 Agent。局域网监听选定网卡的私有 IPv4，按网卡掩码限制来源。隧道模式仅监听 127.0.0.1，由用户自己的工具终止 TLS 并转发 WebSocket。配对时选择的域名属于手机端连接配置，电脑端仅检查收到的本地路径和连接模式。Web 演示在回环地址模拟局域网连接，手机应用拒绝回环配对码。
2. 手机发送 direct.hello，包含模式、版本和随机挑战。电脑在 direct.challenge 中签名回应并提供自己的随机挑战，手机验证电脑身份，返回 direct.auth。双方验证 Ed25519 签名，以临时 X25519 共享秘密与双方签名通过 HKDF-SHA256 派生双向密钥。手机核对加密的 direct.ready 消息中的模式后才发送业务请求。每次重连使用新的临时密钥。
3. 外层 frame 暴露 from、to、seq、time、密文长度及连接元数据。载荷使用 XChaCha20-Poly1305，附加认证数据绑定版本、方向、序号和毫秒时间，24 字节 nonce 的末 8 字节是方向内递增序号。允许时钟误差 120 秒。
4. 配对码包含 v=2、mode、endpoint、agent、token、expires。token 为 32 字节随机值，有效 120 秒，首次请求锁定候选公钥。电脑按指纹确认后立即失效。已配对设备凭公钥身份重新连接，手机本地删除记录不会自动撤销电脑授权。
5. 加密请求格式为 `{version:1, messageId, workspaceId?, action:{type,payload}}`。Agent 用 Zod 严格校验。回执使用 `system.ack`、ackId 与 result 或 error。支持的业务动作以 packages/protocol/index.ts 为准，不提供通用 RPC 转发。
6. 事件使用 `{type:"event",epoch,event:{cursor,type,payload}}`。15 秒一次心跳，客户端超过 45 秒未收到心跳会重连。手机前台恢复重新认证。system.sync 携带上次 epoch 和 cursor，同时作为事件累计确认。可连续补发时按序合并，缺口过大或 Agent 重启后用当前状态及会话历史重建。
7. Agent 保存最多 1000 个事件和约 40 万个 JSON 字符的内存窗口。单次增量超过约 5 万字符改为重新同步。新设备不直接拉取旧事件。历史每页 6 个任务，过长的输出会截断。
8. 同一设备的修改请求先登记 SQLite，再调用 Codex。重复 messageId 返回安全回执。请求中途掉线时查询 system.receipt。处于已登记但无结果的操作需要核对历史，绝不自动重发。这个策略提供至多一次提交，不能保证每次都成功执行。
9. 文件能力通过原连接的 workspace.file.get 和 workspace.file.chunk 一次性拉取加密块，限制为发起设备读取，每块最多 64 KiB，有效 90 秒。每个文件使用独立随机密钥、按块编号的 nonce 与认证数据。文件密钥、随机句柄和 SHA-256 摘要只通过端到端加密消息交付。Web 预览未提供下载入口。

## 会话附件

workspace.attachment.get 接收 threadId 和电脑返回的随机 handle。启用 attachments 后，Agent 解析已允许会话中的回复，过滤不支持的扩展名和越界路径，按顺序在条目的 attachments 数组里登记引用，无法读取的位置可为空。图片生成条目中的原始图片不会直接放进聊天事件。引用最多缓存 256 个，内嵌图片合计最多 12 MiB。取件时校验角色、会话、目录和句柄，文件使用 workspace.file.chunk 单次加密分块传输，每个附件最多 4 MiB。过期时重新读取历史。手动下载仍受 files 开关控制。

## Codex 映射

| 动作 | 本机调用与事件 |
| --- | --- |
| 会话 | thread/list、thread/start、thread/read、thread/turns/list、thread/resume、thread/fork |
| 任务 | turn/start 带 clientUserMessageId，收到 turn/started 后允许 turn/interrupt |
| 进度 | item/started、item/agentMessage/delta、命令和文件输出、item/completed、turn/completed |
| 可选模型 | codex.model.list 分页读取 model/list，过滤隐藏项，按模型返回支持的思考强度 |
| 模型选择 | codex.turn.start 可带 model 和 effort，经校验后传给 turn/start。原生队列 thread/queue/add 沿用原会话设置 |

每个 Agent 可连接多个工作目录。电脑端 SQLite 负责授权和审计。一个工作区可以有多个隧道入口，同一手机公钥同一时间只保留一个连接。断线仅重试当前入口。

## 0.4.0 多工作区

system.sync 返回 workspaces、directChat、角色及全局活跃任务。空标识是主目录，请求中省略 workspaceId，保留原版协议。附加目录使用本机规范路径摘要的前 24 位十六进制作为标识。目录列表共享同一设备角色和连接，权限来自主项目登记的设备。目录标识仅用于路由。服务端按配置的列表查表并校验会话实际 cwd，拒绝未知目录。授权设备可接收整组项目的事件。客户端按工作区与会话 ID 筛选。

共享 RPC 按线程路由通知。每个目录单独管理已恢复会话和活动任务。codex.turn.start 可自动恢复空闲会话，提交前复核角色、工作区与沙箱。回执按设备和消息编号去重，额外工作区同时绑定操作与目录。导出目录按所选项目解析。device.role 通知新版手机重新同步。命令输出只在条目更新时发送摘要，助手正文逐段推送。
