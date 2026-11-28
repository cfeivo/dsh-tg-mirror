# Changelog

## 1.0.1

- Restored the "one text + one voice" reply: each mirrored answer is also read aloud as a Telegram voice bubble. The voice is produced by a fixed **local TTS script** reading that same text - no LLM, no agent, no tool call and no model-generated speech content. Configurable via `voiceEnabled`, `voiceScript`, `voiceBin`, `voiceName`, `voiceMaxChars`, `voiceTmpDir`. Voice failures are silent and never delay the text.
- **Output stays strictly plain text.** No HTML, no `parse_mode`, no table rendering and no image/link rendering: only Markdown markers are stripped, so Telegram shows the same words the Web UI shows. Rich formatting is deliberately not supported.

## 1.0.0

- Initial market-ready release of the single-line Telegram mirror.
- All runtime paths, credential references and API host are configurable; no host-specific values are baked in.
- Added privacy self-check, README, MIT license and publish notes.
