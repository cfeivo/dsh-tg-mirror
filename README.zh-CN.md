# dsh-tg-mirror（中文说明）

DSH Web 的「单线镜像」Telegram 插件。Telegram 只是**当前网页会话**的远程键盘和屏幕，不是另一个机器人会话。

## 它做什么

- Telegram 发来的文字、图片、文件、语音、视频，都投递进网页端正在使用的同一个会话。
- 该会话的模型回复在 `turn/end` 时原样回推到最近一个 Telegram 聊天。
- 网页端自己打字产生的回复也会镜像回 Telegram。

## 明确不做的事

- 不建话题、不映射 topic、不建第二个 agent。
- 不显示命令菜单、快捷提示、审批按钮、状态面板。
- **不选模型、不直接调用模型 API**。模型完全由 DSH 运行时默认决定，选择权归用户。
- 所有 `/` 开头的命令一律忽略。

## 安装

```bash
# 从已发布包安装
dsh plugin --profile web add dsh-tg-mirror

# 从本地源码安装
dsh plugin --profile web add link:/path/to/dsh-tg-mirror
```

profile 中注册 bundle patch（插件 id 保持 `telegram-bot`，以沿用已有配置）：

```yaml
- insert:
    - id: telegram-bot
      name: dsh-tg-mirror
```

配置示例：

```yaml
- id: telegram-bot
  name: dsh-tg-mirror
  config:
    enabled: true
    allowedUsers:
      - "<你的 Telegram user id>"
```

## 配置项

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 设为 `false` 停止轮询。 |
| `allowedUsers` | `[]`（不限） | 允许驱动镜像的 Telegram user id；也可用环境变量 `TELEGRAM_ALLOWED_USERS`（逗号分隔）。 |
| `tokenRef` | `TELEGRAM_BOT_TOKEN` | 凭据引用名，先走 DSH credentials，再走进程环境变量。 |
| `dshHome` | `$DSH_HOME` 或 `~/.dsh` | DSH 数据目录，存储与状态文件都从它推导。 |
| `dataDir` | `<dshHome>/telegram` | 覆盖 `status.json` / `mirror.json` 的写入目录。 |
| `apiHost` | `api.telegram.org` | Telegram Bot API 主机，便于走代理。 |
| `legacyUiChatId` | 未设置 | 可选，用于清理旧运行时残留的菜单/命令栏。 |
| `voiceEnabled` | `true` | 每条文字回复后是否额外发一条语音气泡。 |
| `voiceScript` | `<dshHome>/../dsh-voice/tts.py` | edge-tts 合成脚本路径；也可由 `DSH_TG_MIRROR_VOICE_SCRIPT` 指定。 |
| `voiceBin` | `python3` | 执行合成脚本的解释器。 |
| `voiceName` | `zh-CN-XiaoxiaoNeural` | TTS 音色名。 |
| `voiceMaxChars` | `500` | 单次合成的字数上限。 |
| `voiceTmpDir` | 系统临时目录 `/dsh-tg-voice` | 临时 mp3 目录，发送后即删。 |

Token 只在运行时从凭据或环境变量读取，绝不写入包、README、状态文件或日志。

## 消息与附件

- 文本和图片走官方 `sessionController.prompt()`。
- 非图片文件因官方 prompt 需要 receiptId，改走同一会话 live agent 的 `followup()`，仍然不新建会话。
- 附件通过 DSH `attachments.saveImage` / `saveFile` 保存。
- **回复恒为纯文本**：只去掉 Markdown 标记，不使用 HTML、不设 `parse_mode`，不渲染表格、不渲染图片/链接；超长文本按换行切分为不超过 4000 字的片段。刻意不支持富格式/图文混编。
- 文字回复投递成功后，异步发送一条语音气泡（"一条文字一条语音"）。语音由宿主机固定的**本地 TTS 脚本**朗读同一段文字生成，不调用任何模型、agent 或工具，也绝不由模型生成语音内容；语音失败静默忽略，不影响文字与镜像主链路。设 `voiceEnabled: false` 可关闭语音气泡。

## 隐私与安全

包内不含任何 IP、账号 ID、token 或机器路径。`npm test` 会自动做隐私扫描。状态文件权限为 `0600`。报告问题请发邮件至 **cfeivo@gmail.com**，不要附带 token 或聊天记录。

## 开发与发布

```bash
npm test           # 隐私扫描 + 语法检查
npm pack --dry-run # 检查 tarball 内容
```

上架前见 [PUBLISH.md](PUBLISH.md)；填写你自己的公开仓库地址，不要写入私人地址。
