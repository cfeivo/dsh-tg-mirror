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

Token 只在运行时从凭据或环境变量读取，绝不写入包、README、状态文件或日志。

## 消息与附件

- 文本和图片走官方 `sessionController.prompt()`。
- 非图片文件因官方 prompt 需要 receiptId，改走同一会话 live agent 的 `followup()`，仍然不新建会话。
- 附件通过 DSH `attachments.saveImage` / `saveFile` 保存。
- 回复发出前会去掉 Markdown 标记，让 Telegram 显示的内容和网页一致；长文本按换行切分为不超过 4000 字的片段。

## 隐私与安全

包内不含任何 IP、账号 ID、token 或机器路径。`npm test` 会自动做隐私扫描。状态文件权限为 `0600`。报告问题请发邮件至 **cfeivo@gmail.com**，不要附带 token 或聊天记录。

## 开发与发布

```bash
npm test           # 隐私扫描 + 语法检查
npm pack --dry-run # 检查 tarball 内容
```

上架前见 [PUBLISH.md](PUBLISH.md)；填写你自己的公开仓库地址，不要写入私人地址。
