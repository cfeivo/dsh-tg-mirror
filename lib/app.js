/**
 * DSH_TGBOT_MIRROR_V1
 *
 * Single-line mirror for DSH Web. Telegram is ONLY a remote keyboard and a
 * remote screen for the CURRENT web session:
 *
 *   Telegram text/attachment -> sessionController.prompt() into the web session
 *   web session assistant/message on turn/end -> same text back to Telegram
 *
 * Deliberately absent (all disabled): forum topics, topic->session mapping,
 * model selection, /menu, goal panel, approval buttons, quick prompts,
 * status panels, restart hooks, outbox, principals, separate agents.
 *
 * OUTPUT POLICY (do not change): every reply is sent as PLAIN TEXT ONLY -
 * no parse_mode, no HTML, no tables, no image/link rendering. The mirror
 * shows exactly the words the Web UI shows. Voice is a fixed local TTS
 * script reading that same text; the bot NEVER calls any model/agent/tool
 * to generate speech or speech content.
 *
 * The bot never creates its own conversation line: when no web session exists
 * it asks the official sessionController for ONE session and attaches it to the
 * web workspace, so the Web UI sees and can take over the same conversation.
 * It never selects a provider/model and never calls a model API by itself.
 */
import { randomUUID } from 'node:crypto'
import { execFile as execFileCb } from 'node:child_process'
import { promisify } from 'node:util'
import https from 'node:https'
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const MAX_TG_TEXT = 4000
const POLL_TIMEOUT = 25
const DEFAULT_API_HOST = 'api.telegram.org'

function resolveDshHome(config) {
  const value = config?.dshHome ?? process.env.DSH_HOME
  return typeof value === 'string' && value.trim().length > 0
    ? resolve(value)
    : join(homedir(), '.dsh')
}

const messageOf = (error) => error?.message ?? String(error)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function splitText(text, limit = MAX_TG_TEXT) {
  if (text.length <= limit) return [text]
  const chunks = []
  let rest = text
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit)
    if (cut < Math.floor(limit / 2)) cut = limit
    chunks.push(rest.slice(0, cut))
    rest = rest.slice(cut).replace(/^\n/, '')
  }
  if (rest.length > 0) chunks.push(rest)
  return chunks
}

/**
 * The Web UI renders DSH's Markdown (bold / italic / code / headings) into
 * visual formatting, so the user sees clean text with no asterisks. The same
 * raw bytes sent to Telegram as plain text expose the `**` markers as literal
 * stars ("blank becomes a star"). Strip the common Markdown markers before
 * sending so Telegram mirrors what the Web UI actually displays.
 * No-op for plain text; never touches attachment handling.
 */
function toPlainText(text) {
  if (typeof text !== 'string') return text
  return text
    .replace(/^```[^\n]*$/gm, '')            // fenced code markers
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')    // **bold**
    .replace(/__([^_\n]+?)__/g, '$1')        // __bold__
    .replace(/^(\s*)\*[ \t]/gm, '$1· ')      // "* " bullet -> dot
    .replace(/\*([^*\n]+?)\*/g, '$1')        // *italic*
    .replace(/`([^`\n]+?)`/g, '$1')          // `inline code`
    .replace(/^(\s*)#{1,6}[ \t]+/gm, '$1')   // ### heading
}

/**
 * Spoken text is different from on-screen text: code blocks, links and
 * Markdown decoration sound terrible when read aloud. Strip them so the
 * voice bubble carries the readable sentence only.
 */
function stripVoiceMarkdown(text) {
  return String(text)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*\|?[\s|:-]*-{2,}[\s|:-]*\|?\s*$/gm, ' ') // table separator row
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*_~>#|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const VOICE_EXEC = promisify(execFileCb)

/**
 * Mount the minimal Telegram mirror runtime.
 * @param ctx - Host plugin context.
 * @param config - live plugin configuration.
 */
export function apply(ctx, config) {
  const logger = ctx.logger
  const info = (message) => logger?.info?.(`[telegram-mirror] ${message}`)
  const warn = (message) => logger?.warn?.(`[telegram-mirror] ${message}`)

  const dshHome = resolveDshHome(config)
  const dataDir = resolve(config?.dataDir ?? join(dshHome, 'telegram'))
  const STATUS_PATH = join(dataDir, 'status.json')
  const MIRROR_PATH = join(dataDir, 'mirror.json')
  const PROJCACHE = join(dshHome, 'storages', 'session_projcache', 'sessions')
  const WORKSPACE_JSON = join(dshHome, 'storages', 'workspace.json')
  const API_HOST = config?.apiHost ?? process.env.DSH_TG_MIRROR_API_HOST ?? DEFAULT_API_HOST
  const TOKEN_REF = config?.tokenRef ?? process.env.DSH_TG_MIRROR_TOKEN_REF ?? 'TELEGRAM_BOT_TOKEN'

  // "One text + one voice": after each mirrored text, a fixed LOCAL TTS
  // script reads THAT SAME text into an mp3, sent as a Telegram voice bubble.
  // This is deterministic text-to-speech, NOT a model call: no LLM, no agent,
  // no tool invocation, no extra prompt, no generated speech script. The bot
  // never asks a model to produce anything for the voice. Set voiceEnabled:
  // false to drop the voice bubble entirely.
  const VOICE_ENABLED = config?.voiceEnabled !== false
  const VOICE_BIN = config?.voiceBin ?? process.env.DSH_TG_MIRROR_VOICE_BIN ?? 'python3'
  const VOICE_SCRIPT = resolve(
    config?.voiceScript ?? process.env.DSH_TG_MIRROR_VOICE_SCRIPT ?? join(dirname(dshHome), 'dsh-voice', 'tts.py'),
  )
  const VOICE_NAME = config?.voiceName ?? process.env.DSH_TG_MIRROR_VOICE_NAME ?? 'zh-CN-XiaoxiaoNeural'
  const VOICE_MAX_CHARS = config?.voiceMaxChars ?? 500
  const VOICE_TMP_DIR = resolve(config?.voiceTmpDir ?? join(tmpdir(), 'dsh-tg-voice'))

  let stopped = false
  let offset = 0
  let lastChatId = null
  let lastSessionId = null
  const turnStartIndex = new Map()
  const turnTexts = new Map()
  const handledTurns = new Set()

  /* ---------------------------------------------------------------- config */

  function allowedUsers() {
    const cfg = config?.allowedUsers
    if (Array.isArray(cfg) && cfg.length > 0) return cfg.map(String)
    const env = process.env.TELEGRAM_ALLOWED_USERS
    if (typeof env === 'string' && env.trim().length > 0) {
      return env.split(',').map((value) => value.trim()).filter(Boolean)
    }
    return []
  }

  async function token() {
    try {
      const credentials = ctx.get?.('credentials')
      const resolved = await credentials?.resolve?.(TOKEN_REF)
      if (typeof resolved?.value === 'string' && resolved.value.length > 0) return resolved.value
    } catch {
      // The process environment is the fallback below.
    }
    const ambient = process.env[TOKEN_REF]
    return typeof ambient === 'string' && ambient.length > 0 ? ambient : undefined
  }

  /* --------------------------------------------------------------- status */

  // Keep status in memory. Merging an on-disk file written by the retired
  // runtime would drag stale fields (and its "token is not configured" error)
  // back into every new status frame.
  let statusState = {
    state: 'starting',
    detail: '',
    username: '',
    lastPollAt: 0,
    lastMessageAt: 0,
    lastChatId: null,
    lastOutcome: null,
    sessionId: null,
  }

  async function publishStatus(patch) {
    try { await mkdir(dataDir, { recursive: true }) } catch { /* best effort */ }
    statusState = { ...statusState, ...patch, updatedAt: new Date().toISOString() }
    const next = {
      ...statusState,
      transport: 'https-ipv4',
      agentBridge: 'mirror-v1',
      codeRevision: 'DSH_TGBOT_MIRROR_V1',
      tokenRef: TOKEN_REF,
    }
    try { await writeFile(STATUS_PATH, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 }) } catch { /* best effort */ }
  }

  async function saveMirror() {
    try {
      await mkdir(dataDir, { recursive: true })
      await writeFile(MIRROR_PATH, `${JSON.stringify({ offset, chatId: lastChatId, sessionId: lastSessionId }, null, 2)}\n`, { mode: 0o600 })
    } catch { /* best effort */ }
  }

  async function loadMirror() {
    try {
      const state = JSON.parse(await readFile(MIRROR_PATH, 'utf8'))
      if (Number.isSafeInteger(state.offset)) offset = state.offset
      if (Number.isSafeInteger(state.chatId)) lastChatId = state.chatId
      if (typeof state.sessionId === 'string') lastSessionId = state.sessionId
    } catch { /* first run */ }
  }

  /* ------------------------------------------------------------ telegram */

  async function call(method, payload = {}, timeoutMs = 40_000) {
    const botToken = await token()
    if (botToken === undefined) throw new Error('TELEGRAM_BOT_TOKEN is not configured')
    const body = JSON.stringify(payload)
    return new Promise((resolve, reject) => {
      const request = https.request({
        host: API_HOST,
        port: 443,
        method: 'POST',
        path: `/bot${botToken}/${method}`,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      }, (response) => {
        let data = ''
        response.on('data', (chunk) => { data += chunk })
        response.on('end', () => {
          try {
            const parsed = JSON.parse(data)
            if (parsed.ok !== true) reject(new Error(`${method}: ${parsed.description ?? data.slice(0, 200)}`))
            else resolve(parsed.result)
          } catch (error) { reject(error) }
        })
      })
      request.setTimeout(timeoutMs, () => request.destroy(new Error(`${method} timed out`)))
      request.on('error', reject)
      request.end(body)
    })
  }

  async function downloadFile(filePath) {
    const botToken = await token()
    if (botToken === undefined) throw new Error('TELEGRAM_BOT_TOKEN is not configured')
    return new Promise((resolve, reject) => {
      const request = https.get(`https://${API_HOST}/file/bot${botToken}/${filePath}`, (response) => {
        if (response.statusCode !== 200) {
          response.resume()
          reject(new Error(`file download returned ${response.statusCode}`))
          return
        }
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => resolve(Buffer.concat(chunks)))
        response.on('error', reject)
      })
      request.setTimeout(30_000, () => request.destroy(new Error('file download timed out')))
      request.on('error', reject)
    })
  }

  /**
   * Outgoing text is ALWAYS plain text. No parse_mode, no HTML, no table or
   * image/link rendering: only the Markdown markers are stripped so Telegram
   * shows the same words the Web UI shows. Long answers are split at newlines.
   */
  async function sendAnswer(chatId, text) {
    const plain = toPlainText(text)
    for (const chunk of splitText(plain)) {
      await call('sendMessage', { chat_id: chatId, text: chunk, disable_web_page_preview: true })
    }
  }

  /* -------------------------------------------------------- voice reply */

  /** Upload a local mp3 as a Telegram voice bubble (multipart/form-data). */
  function sendVoice(chatId, mp3Path, signal) {
    const boundary = `----dsh-telegram-voice-${randomUUID()}`
    const head = [
      `--${boundary}\r\nContent-Disposition: form-data; name="chat_id"\r\n\r\n${chatId}\r\n`,
      `--${boundary}\r\nContent-Disposition: form-data; name="voice"; filename="reply.mp3"\r\nContent-Type: audio/mpeg\r\n\r\n`,
    ].join('')
    return readFile(mp3Path).then((data) => {
      const body = Buffer.concat([
        Buffer.from(head, 'utf8'),
        data,
        Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
      ])
      return new Promise((resolve, reject) => {
        void token().then((botToken) => {
          if (botToken === undefined) throw new Error('TELEGRAM_BOT_TOKEN is not configured')
          const request = https.request({
            host: API_HOST,
            port: 443,
            method: 'POST',
            path: `/bot${botToken}/sendVoice`,
            headers: {
              'content-type': `multipart/form-data; boundary=${boundary}`,
              'content-length': body.length,
            },
          }, (response) => {
            let raw = ''
            response.on('data', (chunk) => { raw += chunk })
            response.on('end', () => {
              try {
                const parsed = JSON.parse(raw)
                if (parsed.ok !== true) reject(new Error(`sendVoice: ${parsed.description ?? raw.slice(0, 200)}`))
                else resolve(parsed.result)
              } catch (error) { reject(error) }
            })
          })
          if (signal?.aborted) { request.destroy(new Error('aborted')); return }
          signal?.addEventListener?.('abort', () => request.destroy(new Error('aborted')), { once: true })
          request.setTimeout(120_000, () => request.destroy(new Error('sendVoice timed out')))
          request.on('error', reject)
          request.end(body)
        }).catch(reject)
      })
    })
  }

  async function synthesizeVoice(text) {
    try { await mkdir(VOICE_TMP_DIR, { recursive: true }) } catch { return undefined }
    const out = join(VOICE_TMP_DIR, `v-${randomUUID()}.mp3`)
    try {
      await VOICE_EXEC(VOICE_BIN, [VOICE_SCRIPT, text, out, VOICE_NAME], {
        timeout: 90_000,
        maxBuffer: 2 * 1024 * 1024,
      })
      const info = await stat(out)
      return info.size > 0 ? out : undefined
    } catch (error) {
      warn(`voice synthesize failed: ${messageOf(error)}`)
      return undefined
    }
  }

  /** Fire-and-forget: one voice bubble per mirrored answer. Never blocks text. */
  async function sendVoiceReply(chatId, rawText, signal) {
    let out
    try {
      if (signal?.aborted || !VOICE_ENABLED) return
      const text = stripVoiceMarkdown(rawText).slice(0, VOICE_MAX_CHARS)
      if (text.length === 0) return
      const mp3 = await synthesizeVoice(text)
      if (mp3 === undefined) return
      out = mp3
      await sendVoice(chatId, mp3, signal)
      info(`[voice-reply] sent voice (${text.length} chars)`)
    } catch (error) {
      warn(`voice-reply failed: ${messageOf(error)}`)
    } finally {
      if (out !== undefined) await unlink(out).catch(() => {})
    }
  }

  /**
   * Telegram keeps command lists, the chat menu button and reply keyboards on
   * its SERVER, scoped per chat type. The retired 5687-line runtime registered
   * them; replacing app.js does not remove them, so the old "/" menu and the
   * bottom command bar keep coming back. Clear every scope once per start.
   */
  async function clearLegacyUi(chatId) {
    const scopes = [
      {},
      { scope: { type: 'all_private_chats' } },
      { scope: { type: 'all_group_chats' } },
      { scope: { type: 'all_chat_administrators' } },
      { scope: { type: 'chat', chat_id: chatId } },
    ]
    for (const payload of scopes) {
      try { await call('deleteMyCommands', payload, 15_000) } catch { /* best effort */ }
    }
    try { await call('setChatMenuButton', { menu_button: { type: 'default' } }, 15_000) } catch { /* best effort */ }
    // A persistent ReplyKeyboardMarkup must be removed by sending a message
    // carrying remove_keyboard; delete it right away so nothing is left behind.
    try {
      const sent = await call('sendMessage', {
        chat_id: chatId,
        text: '…',
        reply_markup: { remove_keyboard: true },
      }, 15_000)
      if (Number.isSafeInteger(sent?.message_id)) {
        await call('deleteMessage', { chat_id: chatId, message_id: sent.message_id }, 15_000)
      }
    } catch { /* best effort */ }
    await publishStatus({ legacyUiClearedAt: Date.now() })
  }

  /** Pick one downloadable attachment from a Telegram message. */
  function fileOf(message) {
    if (Array.isArray(message.photo) && message.photo.length > 0) {
      const photo = message.photo[message.photo.length - 1]
      return { id: photo.file_id, image: true, mediaType: 'image/jpeg', name: `photo_${message.message_id}.jpg` }
    }
    const source = message.document ?? message.audio ?? message.voice ?? message.video
      ?? message.animation ?? message.sticker ?? message.video_note
    if (typeof source?.file_id !== 'string') return undefined
    const mediaType = message.document?.mime_type
      ?? (message.voice !== undefined ? 'audio/ogg'
        : message.audio !== undefined ? 'audio/mpeg'
          : message.video !== undefined || message.animation !== undefined || message.video_note !== undefined ? 'video/mp4'
            : message.sticker !== undefined ? 'image/webp' : 'application/octet-stream')
    const kind = message.voice !== undefined ? 'voice'
      : message.audio !== undefined ? 'audio'
        : message.video !== undefined || message.animation !== undefined || message.video_note !== undefined ? 'video'
          : message.sticker !== undefined ? 'sticker' : 'file'
    const name = message.document?.file_name ?? `${kind}_${message.message_id}`
    const image = (mediaType === 'image/jpeg' || mediaType === 'image/png' || mediaType === 'image/webp')
      && message.sticker === undefined
    return { id: source.file_id, image, mediaType, name }
  }

  /* --------------------------------------------------------- web session */

  function sessionQuery() {
    return ctx.sessionQuery ?? ctx.get?.('sessionQuery')
  }

  async function archivedIds() {
    const fromCtx = ctx.get?.('workspaceRegistry')?.archivedSessionIds
    if (Array.isArray(fromCtx)) return new Set(fromCtx)
    try {
      const workspace = JSON.parse(await readFile(WORKSPACE_JSON, 'utf8'))
      return new Set(workspace.global?.archivedSessionIds ?? [])
    } catch { return new Set() }
  }

  async function candidateSessions() {
    const ids = new Set()
    try {
      const records = await sessionQuery()?.listSessions?.(new AbortController().signal)
      for (const record of records ?? []) {
        if (typeof record?.header?.id === 'string') ids.add(record.header.id)
      }
    } catch (error) { warn(`listSessions failed: ${messageOf(error)}`) }
    try {
      const workspace = JSON.parse(await readFile(WORKSPACE_JSON, 'utf8'))
      for (const entry of Object.values(workspace.tables?.workspaces ?? {})) {
        for (const id of entry?.sessionIds ?? []) if (typeof id === 'string') ids.add(id)
      }
    } catch { /* workspace file is optional */ }
    return [...ids]
  }

  async function activityOf(sessionId) {
    try {
      const info = await stat(join(PROJCACHE, `${sessionId}.json`))
      return info.mtimeMs
    } catch { return 0 }
  }

  function defaultCwd() {
    try {
      const entries = ctx.get?.('workspaceRegistry')?.list?.() ?? []
      const preferred = entries.find((entry) => basename(entry?.path ?? '') === 'default-workspace') ?? entries[0]
      if (typeof preferred?.path === 'string' && preferred.path.length > 0) return preferred.path
    } catch { /* fall through */ }
    return process.cwd()
  }

  async function attachToWorkspace(sessionId, cwd) {
    const registry = ctx.get?.('workspaceRegistry')
    if (registry === undefined || typeof registry.list !== 'function') return
    try {
      let workspace = (registry.list() ?? []).find((entry) => entry?.path === cwd)
      if (workspace === undefined && typeof registry.create === 'function') workspace = await registry.create(cwd)
      if (typeof workspace?.attachSession === 'function') await workspace.attachSession(sessionId)
    } catch (error) { warn(`workspace attach failed: ${messageOf(error)}`) }
  }

  /** The "current web session" = the non-archived session with the latest input/output. */
  async function currentWebSession() {
    const archived = await archivedIds()
    const ids = (await candidateSessions()).filter((id) => !archived.has(id))
    let best
    let bestTime = 0
    for (const id of ids) {
      const time = await activityOf(id)
      if (time > bestTime) { bestTime = time; best = id }
    }
    if (typeof best === 'string') return best
    if (typeof lastSessionId === 'string' && !archived.has(lastSessionId)) return lastSessionId

    const controller = ctx.get?.('sessionController')
    if (typeof controller?.createSession !== 'function') throw new Error('sessionController is unavailable')
    const cwd = defaultCwd()
    const created = await controller.createSession({ cwd })
    const agent = created?.agent ?? created
    const sessionId = agent?.session?.id ?? agent?.id
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new Error('sessionController.createSession returned no session id')
    }
    await attachToWorkspace(sessionId, cwd)
    info(`created shared web session ${sessionId}`)
    return sessionId
  }

  async function liveAgent(sessionId) {
    const live = ctx.get?.('agents')?.get(sessionId)
    if (live !== undefined) return live
    const controller = ctx.get?.('sessionController')
    if (typeof controller?.resume === 'function') {
      const resumed = await controller.resume(sessionId)
      return resumed?.agent ?? resumed
    }
    throw new Error(`session ${sessionId} is not live`)
  }

  /**
   * Deliver one user message into the current web session through the same
   * official call the Web input field uses. File attachments fall back to the
   * session's own live agent (prompt() requires staged receipt ids for files),
   * still inside the SAME session - no new topic, agent, or model call.
   */
  async function deliver(sessionId, content, requestId) {
    const controller = ctx.get?.('sessionController')
    const hasFile = content.some((part) => part?.type === 'file')
    if (!hasFile && typeof controller?.prompt === 'function') {
      // ctx.get('sessionController') is the GATEWAY-facing controller:
      //   async prompt(request, signal) { signal.throwIfAborted(); ... }
      // The second argument MUST be a real AbortSignal. Passing a plain
      // source object throws immediately, before the prompt is ever queued
      // (this was the "signal.throwIfAborted is not a function" failure).
      // The gateway builds { kind: 'user', rpcId: request.requestId }
      // itself, exactly like the Web input field's RPC call.
      const signal = new AbortController().signal
      await controller.prompt(
        { sessionId, requestId, mode: 'queue', content },
        signal,
      )
      return
    }
    const agent = await liveAgent(sessionId)
    if (typeof agent?.followup !== 'function') throw new Error('session agent has no followup()')
    agent.followup({ id: randomUUID(), role: 'user', content, source: { kind: 'user', rpcId: requestId } })
  }

  /* ------------------------------------------------- web output -> Telegram */

  /** Extract visible assistant text from a session event, whatever shape it uses. */
  function textOfEvent(event) {
    const data = event?.data
    const message = data?.message ?? data
    const candidates = [message?.content, data?.content, message?.sections, data?.sections]
    for (const content of candidates) {
      if (!Array.isArray(content)) continue
      const text = content
        .filter((block) => block?.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('\n')
        .trim()
      if (text.length > 0) return text
    }
    if (typeof message?.text === 'string' && message.text.trim().length > 0) return message.text.trim()
    return ''
  }

  function recordAssistant(sessionId, event) {
    const text = textOfEvent(event)
    if (text.length === 0) return
    const state = turnTexts.get(sessionId) ?? { final: [], chunks: [], seen: new Set() }
    const key = `${event?.type}:${event?.seq ?? event?.time ?? ''}`
    if (state.seen.has(key)) return
    state.seen.add(key)
    if (event?.type === 'assistant/message') state.final.push(text)
    else state.chunks.push(text)
    turnTexts.set(sessionId, state)
  }

  async function onSessionEvent(session, event) {
    const sessionId = session?.id
    if (typeof sessionId !== 'string') return

    if (event?.type === 'turn/start') {
      turnTexts.set(sessionId, { final: [], chunks: [], seen: new Set() })
      try {
        const signal = new AbortController().signal
        const surface = await sessionQuery()?.readSurface?.(sessionId, signal)
        turnStartIndex.set(sessionId, surface?.events?.length ?? 0)
      } catch { turnStartIndex.set(sessionId, 0) }
      return
    }

    if (event?.type === 'assistant/message' || event?.type === 'assistant/live-chunk') {
      recordAssistant(sessionId, event)
      return
    }
    if (event?.type !== 'turn/end') return

    const key = `${sessionId}:${event.time ?? 0}:${event.data?.turn ?? ''}`
    if (handledTurns.has(key)) return
    handledTurns.add(key)
    if (handledTurns.size > 400) handledTurns.delete(handledTurns.values().next().value)

    // Session projections are committed just after the event is emitted.
    await sleep(180)

    // 1) Preferred: the same events the Web UI renders, captured live.
    const captured = turnTexts.get(sessionId)
    let texts = (captured?.final.length ?? 0) > 0
      ? [...captured.final]
      : [...(captured?.chunks ?? [])]
    turnTexts.delete(sessionId)

    // 2) Fallback: replay the committed surface when the live stream gave
    //    nothing (cold session, replacement-only events, or a missed event).
    if (texts.length === 0) {
      let events = []
      try {
        const signal = new AbortController().signal
        const surface = await sessionQuery()?.readSurface?.(sessionId, signal)
        events = surface?.events ?? []
      } catch (error) { warn(`readSurface failed: ${messageOf(error)}`) }
      const from = Math.max(0, turnStartIndex.get(sessionId) ?? 0)
      for (let index = from; index < events.length; index += 1) {
        if (events[index]?.type !== 'assistant/message') continue
        const text = textOfEvent(events[index])
        if (text.length > 0) texts.push(text)
      }
      if (texts.length === 0 && events.length > 0) {
        for (let index = events.length - 1; index >= 0; index -= 1) {
          if (events[index]?.type === 'user/message') break
          const text = textOfEvent(events[index])
          if (text.length > 0) { texts.unshift(text); break }
        }
      }
    }
    turnStartIndex.delete(sessionId)

    const answer = texts.join('\n\n').trim()
    if (answer.length === 0) {
      await publishStatus({ lastOutcome: 'no-text', lastTurnReason: event?.data?.reason?.kind ?? null })
      return
    }
    if (!Number.isSafeInteger(lastChatId)) {
      await publishStatus({ lastOutcome: 'no-telegram-chat', sessionId })
      return
    }
    try {
      await sendAnswer(lastChatId, answer)
      await publishStatus({ state: 'running', detail: '', lastOutcome: 'mirrored', sessionId, lastMessageAt: Date.now() })
      // One text + one voice, exactly like the retired bot. Fired after text
      // is delivered; failures are silent and never affect the mirror path.
      if (VOICE_ENABLED) {
        void sendVoiceReply(lastChatId, answer, new AbortController().signal)
          .then(() => publishStatus({ lastVoiceAt: Date.now() }))
          .catch((error) => warn(`voice-reply task: ${messageOf(error)}`))
      }
    } catch (error) {
      warn(`sendAnswer failed: ${messageOf(error)}`)
      await publishStatus({ state: 'running', lastOutcome: 'send-failed', detail: messageOf(error) })
    }
  }

  ctx.on('session/event', (session, event) => {
    void onSessionEvent(session, event).catch((error) => warn(`session event: ${messageOf(error)}`))
  }, { global: true })

  /* -------------------------------------------------------------- polling */

  async function handleUpdate(update) {
    const message = update?.message
    const chatId = message?.chat?.id
    if (!Number.isSafeInteger(chatId)) return

    const allowed = allowedUsers()
    if (allowed.length > 0 && !allowed.includes(String(message?.from?.id))) {
      warn(`ignored message from ${message?.from?.id}: not in allowedUsers`)
      return
    }

    const raw = typeof message.text === 'string' ? message.text
      : typeof message.caption === 'string' ? message.caption : ''
    const text = raw.trim()
    if (text.startsWith('/')) return // every command / menu is disabled

    const content = []
    if (text.length > 0) content.push({ type: 'text', text })

    const file = fileOf(message)
    if (file !== undefined) {
      try {
        const info = await call('getFile', { file_id: file.id })
        if (typeof info?.file_path !== 'string') throw new Error('Telegram returned no file path')
        const bytes = await downloadFile(info.file_path)
        const store = ctx.get?.('attachments')
        if (store === undefined) throw new Error('DSH attachment store is unavailable')
        if (file.image && typeof store.saveImage === 'function') {
          content.push({ type: 'image', attachment: await store.saveImage({ data: bytes, mediaType: file.mediaType, name: file.name }) })
        } else if (typeof store.saveFile === 'function') {
          content.push({ type: 'file', attachment: await store.saveFile({ data: bytes, name: file.name }) })
        } else {
          throw new Error('attachment store has no save method')
        }
      } catch (error) {
        warn(`attachment failed: ${messageOf(error)}`)
        content.push({ type: 'text', text: `[附件 ${file.name} 未能读取: ${messageOf(error)}]` })
      }
    }
    if (content.length === 0) return

    const sessionId = await currentWebSession()
    lastChatId = chatId
    lastSessionId = sessionId
    offset = update.update_id + 1
    await saveMirror()

    const requestId = `telegram:${chatId}:${message.message_id}`
    await deliver(sessionId, content, requestId)
    await publishStatus({
      state: 'running',
      detail: '',
      lastOutcome: 'allowed',
      lastMessageAt: Date.now(),
      lastChatId: chatId,
      sessionId,
    })
  }

  async function start() {
    await loadMirror()
    if (config?.enabled === false) {
      await publishStatus({ state: 'disabled', detail: 'telegram-bot disabled in config' })
      return
    }
    const botToken = await token()
    if (botToken === undefined) {
      await publishStatus({ state: 'idle', detail: 'TELEGRAM_BOT_TOKEN is not configured' })
      return
    }
    let me
    try { me = await call('getMe', {}) } catch (error) {
      await publishStatus({ state: 'error', detail: messageOf(error) })
      throw error
    }
    await publishStatus({ state: 'running', detail: '', username: me?.username ?? '', startupStage: 'polling' })
    // Server-side leftovers from an older runtime ("/" menu, bottom bar).
    // Only clean up when a chat id is actually known; never ship one.
    const legacyChat = config?.legacyUiChatId
    const uiChat = Number.isSafeInteger(lastChatId) ? lastChatId
      : Number.isSafeInteger(legacyChat) ? legacyChat : undefined
    if (Number.isSafeInteger(uiChat)) {
      void clearLegacyUi(uiChat).catch((error) => warn(`clearLegacyUi failed: ${messageOf(error)}`))
    }
    stopped = false
    let failures = 0
    while (!stopped) {
      try {
        const updates = await call('getUpdates', {
          offset,
          timeout: POLL_TIMEOUT,
          allowed_updates: ['message'],
        })
        failures = 0
        for (const update of updates ?? []) {
          if (!Number.isSafeInteger(update.update_id)) continue
          offset = update.update_id + 1
          try { await handleUpdate(update) } catch (error) {
            warn(`update ${update.update_id}: ${messageOf(error)}`)
            await publishStatus({ lastOutcome: 'update-failed', detail: messageOf(error) })
          }
        }
        await saveMirror()
        await publishStatus({ state: 'running', lastPollAt: Date.now() })
      } catch (error) {
        failures += 1
        await publishStatus({ state: failures > 3 ? 'error' : 'running', detail: messageOf(error) })
        await sleep(Math.min(30_000, 1000 * failures))
      }
    }
  }

  ctx.effect(() => {
    void start().catch((error) => warn(`start failed: ${messageOf(error)}`))
    return () => { stopped = true }
  }, 'dsh-telegram-bot: mirror runtime')
}
