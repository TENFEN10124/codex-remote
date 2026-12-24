<p align="center"><img src="apps/mobile/assets/brand.png" width="88" height="88" alt="Codex Remote"></p>
<h1 align="center">Codex Remote</h1>
<p align="center">在 Android 手机上继续 Windows 电脑里的 Codex 会话。</p>
<p align="center"><a href="https://github.com/TENFEN10124/codex-remote/releases/tag/v1.0.0">下载正式版 1.0.0</a> · <a href="PLUGIN.md">桌面插件</a> · <a href="docs/mobile.md">手机使用指南</a> · <a href="THIRD_PARTY.md">灵感与来源</a></p>

在电脑上开始一项任务，离开工位后，打开手机就能查看进度、阅读回复或发出下一条指令。代码、会话和模型配置留在原来的电脑上，手机通过局域网或你选择的穿透隧道接入。

本项目由 Windows 本地插件和 Android 客户端组成，独立开发，与 OpenAI 和 AI-HUB 无隶属关系。

## 从哪里开始

在 [GitHub Releases](https://github.com/TENFEN10124/codex-remote/releases) 下载前两项即可使用。每个文件均附有同名的 `.sha256` 校验文件。

| 文件 | 用途 |
| --- | --- |
| `Codex-Remote-Plugin-1.0.0.zip` | Windows 桌面插件、安装程序和本地配置面板 |
| `Codex-Remote-1.0.0.apk` | 已签名的 Android 应用，可覆盖安装 0.5.9 |
| `Codex-Remote-1.0.0.zip` | 开发与演示包，含源码、预构建插件、Web 预览和依赖声明 |

**电脑准备**　安装带插件管理功能的 Codex、可运行的 Codex CLI 和 Node.js 24.14 或更高版本。请使用普通 Windows 用户操作。手机需要 Android 7.0 或更高版本。

1. **安装插件**　将插件 ZIP 解压到固定目录，双击 `Install.cmd`。完全退出并重新打开 Codex，在插件管理中选择 **Codex Remote → 连接设置 → 打开配置**。也可以双击 `Panel.cmd`。
2. **选择线路**　同一局域网内选电脑的私有 IPv4 网卡。外出使用时选择「自选隧道」，填写自己的 HTTPS 或 WSS 域名，把 WebSocket 流量转发到电脑的 `127.0.0.1:8787`。若改过端口，请以面板为准。
3. **配对手机**　安装 APK，在电脑点击「启动并配对」，用手机「设备管理」扫码。核对两端显示的手机指纹，在电脑上选择「只读」或「操作员」并确认。二维码有效期为 120 秒。
4. **继续对话**　手机输入框上方的文件夹用于切换工作区。点左上角打开会话列表，选择原会话，或直接在新对话中发送任务。需要发消息时请选择操作员。

> **授权前请确认共享范围。** 桌面插件默认共享全部有效本地项目，包括之后新增的项目。操作员默认可以提交写入任务、查看同目录历史、给原会话排队、读取附件和下载导出文件。可停用服务后在「连接设置」收窄权限。请勿公开二维码、配置面板、Codex 自身接口或私有隧道地址。详见[安全说明](docs/security.md)。

## 手机上可以做什么

| 场景 | 操作与行为 |
| --- | --- |
| 电脑正在处理任务 | 将下一条指令加入原会话队列。排队消息沿用原会话的权限、模型和思考强度。 |
| 切换不同项目 | 自动识别 Codex 项目，展示自定义名称和实际路径，每 15 秒同步目录变化。 |
| 阅读较长回复 | 按轮次折叠运行记录，保留正文、链接、表格、简单图表、图片和交付文件。 |
| 调整模型 | 在「会话设置」中选择电脑提供的模型和思考强度。 |
| 返回应用 | 先显示封面，静默连接上次成功使用的入口，读取最新消息并恢复原工作区和会话。手动断开会暂停重连。 |

手机进入后台时断开网络连接。再次打开时，应用从系统安全存储读取上次工作区的名称、工作区标识与会话标识，向电脑请求最新内容。恢复记录不包含对话正文和草稿。电脑需要保持运行，穿透隧道由使用者自行维护。

## 连接与实现

```mermaid
flowchart LR
  M[Android 手机] -->|同一子网| P[Windows 插件]
  M -->|WSS| T[自选穿透隧道]
  T -->|本机回环地址| P
  P --> A[Codex App Server]
  A --> W[项目与会话]
```

两种连接模式每次启用一种。配对后，手机与插件对业务消息做端到端加密。项目未内置公共中转、备用线路或云推送。模型调用和工具访问仍依赖电脑上的 Codex 配置。

- [连接示例、终端模式与故障排查](docs/advanced.md)
- [架构、协议与源码目录](docs/protocol.md)
- [版本验收记录与真机复测步骤](docs/verification.md)

## 从源码运行

Git 仓库保存源码及图标。克隆后请先构建插件，再使用安装脚本。开发环境另需 Git 和 OpenSSL，运行集成测试需要可用的 Codex CLI。

```powershell
npm ci
npm run plugin:build
npm run check
npm test
npm run plugin:zip
```

用 `npm run bundle` 导出手机与 Web 资源，随后运行 `npm run release` 生成开发与演示包。双击 `Demo.cmd` 可在临时项目中体验本地演示，演示使用真实 Codex 进程和固定回复的模拟模型。

Android 开发需要 JDK 和 Android SDK。在 `apps/mobile` 中运行 `npx expo run:android` 可启动开发版。正式 APK 单独构建和签名，仓库不提供签名密钥。项目版本记录于根目录、移动端和插件的清单中，构建插件时会检查三者是否一致。

## 灵感与致谢

感谢 [WNLUO/dsh-mobile-plugin](https://github.com/WNLUO/dsh-mobile-plugin) 的开源工作。我们参考了[该版本](https://github.com/WNLUO/dsh-mobile-plugin/tree/f3ffcec0a5a6f8cc21a399de4bc4a14e48972929)的传输与业务分层、短时配对邀请和任务回执设计，并为 Codex 实现了独立的运行时适配和会话同步。

手机界面参考 AI-HUB Android 中文版 0.5.183，沿用了 14 个色值和 20 条中文短标签。原始 APK 未随项目分发。来源、对应代码、上游 MIT 许可和图标说明见 [THIRD_PARTY.md](THIRD_PARTY.md)。
