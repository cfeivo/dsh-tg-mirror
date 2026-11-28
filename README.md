# dsh-tg-mirror

Single-line Telegram mirror for DSH Web.

Telegram is only a remote keyboard and a remote screen for the **current DSH web session**:

- Incoming Telegram text / photos / files / audio / video are delivered into the same web session the Web UI is using.
- Assistant output from that session is mirrored back to the last Telegram chat when `turn/end` fires.

There are no topics, no separate agents, no command menus, no quick prompts, no approval UI and **no model selection**. The plugin never calls a model API by itself; the model is whatever DSH's runtime default is.

## Install

```bash
# From a published package / tarball
dsh plugin --profile web add dsh-tg-mirror

# From a local checkout
dsh plugin --profile web add link:/path/to/dsh-tg-mirror
```

Register the bundle patch in the profile (the plugin id stays `telegram-bot` so existing config keeps working):

```yaml
- insert:
    - id: telegram-bot
      name: dsh-tg-mirror
```

Example profile config:

```yaml
- id: telegram-bot
  name: dsh-tg-mirror
  config:
    enabled: true
    allowedUsers:
      - "<your-telegram-user-id>"
```

## Configuration

| Key | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | Set `false` to disable polling. |
| `allowedUsers` | `[]` (allow all) | Telegram user ids allowed to drive the mirror. Also accepts `TELEGRAM_ALLOWED_USERS` (comma separated). |
| `tokenRef` | `TELEGRAM_BOT_TOKEN` | Credential reference resolved through DSH `credentials`, then process env. |
| `dshHome` | `$DSH_HOME` or `~/.dsh` | DSH data home. Storage and status files are derived from it. |
| `dataDir` | `<dshHome>/telegram` | Override where `status.json` / `mirror.json` are written. |
| `apiHost` | `api.telegram.org` | Telegram Bot API host, useful for proxies. |
| `legacyUiChatId` | unset | Optional chat id used once to clear command/menu leftovers from an older runtime. |
| `voiceEnabled` | `true` | Send a voice bubble after each mirrored text reply. |
| `voiceScript` | `<dshHome>/../dsh-voice/tts.py` | edge-tts synthesis script; override with `DSH_TG_MIRROR_VOICE_SCRIPT`. |
| `voiceBin` | `python3` | Interpreter used to run the synthesis script. |
| `voiceName` | `zh-CN-XiaoxiaoNeural` | TTS voice name. |
| `voiceMaxChars` | `500` | Max characters per synthesis. |
| `voiceTmpDir` | system temp `/dsh-tg-voice` | Temporary mp3 directory, cleaned after sending. |

The bot token is read from DSH credentials or the environment. It is never written into the package, README, status file or logs.

## Behavior notes

- Commands (`/...`) are ignored on purpose.
- Replies are sent as **plain text only**. Markdown markers are stripped; there is no HTML, no `parse_mode`, no table rendering and no image/link rendering. Long answers are split at newlines into chunks of at most 4000 characters. Rich formatting is deliberately unsupported.
- After each text reply, a voice bubble is sent asynchronously ("one text + one voice"). It is produced by a fixed **local TTS script** reading that same text: no model, agent or tool is called, and no model ever generates speech or speech content. Voice failures are silent and never affect the text or mirror path. Set `voiceEnabled: false` to disable the voice bubble.
- File attachments use the DSH attachment store; non-image files are appended to the same session via the live agent's `followup()`.

## Development

```bash
npm test          # privacy scan + syntax checks
npm pack --dry-run
```

See [PUBLISH.md](PUBLISH.md) before submitting to a plugin market.

中文说明见 [README.zh-CN.md](README.zh-CN.md)。

## Contact

Author contact: **cfeivo@gmail.com**. Please report bugs or security issues there; do not include tokens or private chat history.
