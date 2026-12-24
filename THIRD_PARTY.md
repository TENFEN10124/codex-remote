# 灵感、资源与第三方声明

## WNLUO / dsh-mobile-plugin

[AI-HUB 移动端插件](https://github.com/WNLUO/dsh-mobile-plugin) 为 Codex Remote 的早期设计提供了参考。项目记录的参考版本是 [f3ffcec0](https://github.com/WNLUO/dsh-mobile-plugin/tree/f3ffcec0a5a6f8cc21a399de4bc4a14e48972929)。

| 参考思路 | Codex Remote 的实现位置 |
| --- | --- |
| 将网络连接与具体业务分开 | `packages/protocol/transport.ts` 和 `packages/protocol/client.ts` |
| 用短时邀请完成首次配对，在电脑上核对设备 | `apps/desktop-agent/agent.ts` 和 `apps/mobile/App.tsx` |
| 断线后查询任务回执，避免盲目重发 | `apps/desktop-agent/store.ts` 和 `apps/mobile/App.tsx` |

本项目另行实现了 Codex App Server 适配、工作区发现、会话投影和直连消息格式。两套客户端使用不同协议。

## 移动界面与图标

- 界面参考了 AI-HUB Android 中文版的聊天首页、会话抽屉和工作区选择方式。参考包为 `ai-hub-android-cn.apk`，应用 ID 为 `com.dsh.mobile`，版本 0.5.183，构建号 603。
- `scripts/import-hub-ui.mjs` 从上述指定版本读取了 14 个色值和 20 条中文短标签，结果保存在 `apps/mobile/src/hub.json`。界面由 React Native 组件实现。常规构建使用已保存的资源表，无需参考 APK。仓库和发布包均未附带该 APK 或其可执行字节码。
- 项目图标来自维护者提供的 `Codex Remote.png`。移动端和桌面插件共用图标源文件。相关名称、图形及第三方资源的权利归各自权利人所有。
- Codex Remote 是独立开发的客户端和插件。本项目与 OpenAI 和 AI-HUB 无隶属关系。

## 依赖与许可

依赖的准确版本由 `package-lock.json` 记录。完整发布包的 `dist/NOTICES.txt` 汇总依赖声明，桌面插件的 `bin/THIRD-PARTY.txt` 收录打包依赖的许可文本。

以下为 [dsh-mobile-plugin 参考提交的许可证](https://github.com/WNLUO/dsh-mobile-plugin/blob/f3ffcec0a5a6f8cc21a399de4bc4a14e48972929/LICENSE)。其适用范围为对应上游材料。Codex Remote 自有代码和单独取得的 APK 资源不在此声明中另行授权。

```text
MIT License

Copyright (c) 2026 WNLUO

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
