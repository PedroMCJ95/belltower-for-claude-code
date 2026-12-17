// Phone push: ntfy and Telegram. Failures are swallowed; nothing returned or
// thrown ever contains the URL, a topic or a token.
import { header } from './i18n'
import { clean } from './sanitize'
import { patchSettingsChecked, type Kind, type Lang, type Settings } from './settings'

export type PhoneSecrets = { ntfyTopic?: string; ntfyToken?: string; telegramBotToken?: string; telegramChatId?: string }
export type PhonePayload = { title: string; text: string; priority: 'default' | 'high'; tags: string }
export type PhoneResult = { ok: boolean; reason?: 'not_configured' | 'network' | 'bad_config' }

const TAGS: Record<Kind, string> = {
  progress: 'gear',
  milestone: 'white_check_mark',
  question: 'raised_hand',
  done: 'tada',
  error: 'rotating_light',
  subagent: 'robot',
}

// "type" mode never carries the project name or any body text.
export function buildPhonePayload(kind: Kind, lang: Lang, s: Pick<Settings, 'phone' | 'privacy'>, project: string, body: string): PhonePayload {
  const h = header(lang, kind)
  const priority = kind === 'question' || kind === 'error' ? 'high' : 'default'
  if (s.phone.content === 'summary') {
    const title = s.privacy.hideProject || project === '' ? 'Claude Code' : `${project} · Claude Code`
    return { title, text: body !== '' ? `${h}: ${body}` : h, priority, tags: TAGS[kind] }
  }
  return { title: 'Claude Code', text: `Claude Code — ${h}`, priority, tags: TAGS[kind] }
}

export const phoneWanted = (s: Pick<Settings, 'phone'>, kind: Kind): boolean => s.phone.enabled && s.phone.events.includes(kind)

const asciiHeader = (v: string): string =>
  v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7E]/g, '-').slice(0, 120)

const TOPIC_OK = /^[A-Za-z0-9_-]{1,64}$/
const NTFY_TOKEN_OK = /^[A-Za-z0-9_-]{4,128}$/
const TG_TOKEN_OK = /^\d{3,20}:[A-Za-z0-9_-]{10,100}$/
const TG_CHAT_OK = /^-?\d{1,20}$|^@[A-Za-z0-9_]{3,64}$/

// Whether the channel has everything it needs (no network involved).
export function phoneConfigured(s: Pick<Settings, 'phone'>, sec: PhoneSecrets): boolean {
  if (!s.phone.enabled) return false
  return s.phone.channel === 'telegram' ? !!sec.telegramBotToken && !!sec.telegramChatId : !!sec.ntfyTopic && s.phone.server !== ''
}

export async function sendPhone($: any, s: Pick<Settings, 'phone'>, sec: PhoneSecrets, p: PhonePayload): Promise<PhoneResult> {
  try {
    if (!phoneConfigured(s, sec)) return { ok: false, reason: 'not_configured' }
    let url: string
    // redirect: 'manual' so a 3xx answer is a failure, never a second request to another host.
    const init: Record<string, unknown> = { method: 'POST', timeoutMs: 8000, redirect: 'manual' }
    if (s.phone.channel === 'telegram') {
      const token = String(sec.telegramBotToken)
      const chat = String(sec.telegramChatId)
      if (!TG_TOKEN_OK.test(token) || !TG_CHAT_OK.test(chat)) return { ok: false, reason: 'bad_config' }
      url = `https://api.telegram.org/bot${token}/sendMessage`
      init.headers = { 'Content-Type': 'application/json' }
      init.body = JSON.stringify({ chat_id: chat, text: p.title === 'Claude Code' ? p.text : `${p.title}\n${p.text}` })
    } else {
      const topic = String(sec.ntfyTopic)
      const tok = sec.ntfyToken ? String(sec.ntfyToken) : ''
      if (!TOPIC_OK.test(topic) || (tok !== '' && !NTFY_TOKEN_OK.test(tok))) return { ok: false, reason: 'bad_config' }
      url = `${s.phone.server.replace(/\/+$/, '')}/${topic}`
      const headers: Record<string, string> = { Title: asciiHeader(p.title), Tags: p.tags, Priority: p.priority }
      if (tok !== '') headers.Authorization = `Bearer ${tok}`
      init.headers = headers
      init.body = p.text
    }
    const r = await $.http.fetch(url, init)
    const good = r && r.ok === true && (typeof r.status !== 'number' || (r.status >= 200 && r.status < 300))
    return good ? { ok: true } : { ok: false, reason: 'network' }
  } catch {
    return { ok: false, reason: 'network' }
  }
}

// ---- changing the server ----------------------------------------------------
// The server receives the topic and the token, so changing it is never one step: a command only
// stages the value (the model could run commands), and the person confirms it in the pane.

export const PENDING_SERVER_KEY = 'pending-server'
export const PENDING_TTL_MS = 10 * 60_000
// A nonce in the shared store that changes whenever the server (host) changes or a new topic is made.
// Every session compares it before sending and drops the topic and token it loaded if it moved.
export const EPOCH_KEY = 'phone-epoch'

export const hostOf = (server: string): string => {
  try {
    return new URL(server).host.toLowerCase()
  } catch {
    return ''
  }
}

export async function stageServer($: any, server: string): Promise<void> {
  await $.store.set(PENDING_SERVER_KEY, { server, at: await $.clock.now() })
}

// The staged server and when it was staged; null when nothing is staged or it is older than 10 minutes.
export async function pendingServerInfo($: any): Promise<{ server: string; at: number } | null> {
  try {
    const v: any = await $.store.get(PENDING_SERVER_KEY)
    if (typeof v?.server !== 'string' || v.server === '' || typeof v.at !== 'number') return null
    const now: number = await $.clock.now()
    return now - v.at >= 0 && now - v.at < PENDING_TTL_MS ? { server: v.server, at: v.at } : null
  } catch {
    return null
  }
}

export async function pendingServer($: any): Promise<string> {
  return (await pendingServerInfo($))?.server ?? ''
}

export async function clearPendingServer($: any): Promise<void> {
  try {
    await $.store.set(PENDING_SERVER_KEY, '')
  } catch {
    // nothing staged
  }
}

// Moves the shared epoch: every other open session then drops the topic and the token it loaded (it
// cannot read a new one: secrets reach a session only when it starts) and sends nothing to ntfy until
// it is restarted. Returns the new value, or null when it could not be set.
export async function bumpEpoch($: any): Promise<string | null> {
  try {
    const nonce = `${await $.clock.now()}-${Math.random().toString(36).slice(2)}`
    await $.store.set(EPOCH_KEY, nonce)
    return nonce
  } catch {
    return null
  }
}

export async function phoneEpoch($: any): Promise<string> {
  try {
    const v = await $.store.get(EPOCH_KEY)
    return typeof v === 'string' ? v : ''
  } catch {
    return ''
  }
}

// ---- secrets ------------------------------------------------------------------
// A userConfig field marked sensitive has NO /config row, so $.config can neither read nor write it.
// Secrets reach this module only as `options` when it loads. They are written with the CLI
// (`claude plugin configure <id> --values-stdin`, the value on stdin, never in argv), and the session
// that saved one keeps it in memory (ctx.secrets) as an override until it restarts.
export type SecretField = 'ntfyTopic' | 'ntfyToken' | 'telegramBotToken' | 'telegramChatId'
export type SecretsCtx = { secrets: PhoneSecrets; epoch?: string; topicHost?: string; unsaved?: boolean; dropped?: boolean; pluginId?: string | null }
export type SecretSave = { ok: true; id: string } | { ok: false; why: string; id: string | null; label: string }

const FIELD_LABEL: Record<SecretField, string> = {
  ntfyTopic: 'ntfy topic',
  ntfyToken: 'ntfy access token',
  telegramBotToken: 'Telegram bot token',
  telegramChatId: 'Telegram chat id',
}
const PLUGIN_ID_OK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}@[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const CLI_TIMEOUT_MS = 20_000
const noSlash = (p: string): string => p.replace(/\/+$/, '')

// The message of a thrown value, with every secret removed and anything secret-looking masked.
export function errorWhy(e: unknown, ...secrets: string[]): string {
  let m = e instanceof Error ? e.message : typeof e === 'string' ? e : ''
  for (const x of secrets) if (x !== '') m = m.split(x).join('')
  m = clean(m, 120).trim()
  return m === '' ? 'unknown error' : m
}

// The full `<name>@<marketplace>` id the CLI knows this plugin by, from `claude plugin list --json`. The
// `claude` command is found on the PATH (the same trust as every other tool the person runs; there is no
// portable absolute path to it). A listing is matched by installPath: an exact match whose name is this
// plugin's own first; a listed folder
// that merely CONTAINS this plugin's root counts only when it is the one candidate and its name is this
// plugin's own (another plugin's folder must never get the topic). `why` says what failed when `id` is null:
// 'cli' (could not be run or read: no `claude` on the PATH, a failure, a truncated or odd answer) or
// 'not-listed' (the list is fine but has no entry for this folder: a --plugin-dir load).
export type IdLookup = { id: string | null; why: 'ok' | 'cli' | 'not-listed' }

export async function lookupPluginId($: any): Promise<IdLookup> {
  try {
    const r: any = await $.process.run(['claude', 'plugin', 'list', '--json'], { timeoutMs: CLI_TIMEOUT_MS })
    if (r?.exitCode !== 0 || r?.isStdoutTruncated === true) return { id: null, why: 'cli' }
    const list: unknown = JSON.parse(String(r.stdout ?? ''))
    const root = noSlash(String($.plugin.root ?? ''))
    if (!Array.isArray(list) || root === '') return { id: null, why: 'cli' }
    const name = String($.plugin.name ?? '')
    const entries = (list as any[]).filter(x => typeof x?.id === 'string' && typeof x?.installPath === 'string' && PLUGIN_ID_OK.test(x.id) && noSlash(x.installPath) !== '')
    const exact = entries.filter(x => noSlash(x.installPath) === root)
    const own = name === '' ? undefined : exact.find(x => x.id.split('@')[0] === name)
    if (own !== undefined) return { id: own.id, why: 'ok' }
    if (exact.length > 0) return { id: null, why: 'not-listed' } // a foreign name on this folder is never ours
    const inside = entries.filter(x => root.startsWith(`${noSlash(x.installPath)}/`))
    if (inside.length === 1 && name !== '' && inside[0].id.split('@')[0] === name) return { id: inside[0].id, why: 'ok' }
    return { id: null, why: 'not-listed' }
  } catch {
    return { id: null, why: 'cli' }
  }
}

export async function ownPluginId($: any): Promise<string | null> {
  return (await lookupPluginId($)).id
}

// Stores the non-empty values in the plugin's secure options through the CLI. The values travel on stdin
// only; nothing returned or thrown contains them. A value can be replaced but never cleared this way
// (an empty string is ignored by the CLI). On failure the caller keeps the value in memory and tells the
// person to run `/plugin configure`; `id` is then null when this plugin's id could not be resolved.
export async function saveSecrets($: any, values: Partial<Record<SecretField, string>>): Promise<SecretSave> {
  const entries = (Object.entries(values) as [SecretField, unknown][]).filter(([, v]) => typeof v === 'string' && v !== '') as [SecretField, string][]
  const secrets = entries.map(([, v]) => v)
  const label = entries.map(([f]) => FIELD_LABEL[f]).join(', ')
  const { id, why: idWhy } = await lookupPluginId($)
  const fail = (why: string): SecretSave => ({ ok: false, why: errorWhy(why, ...secrets), id, label })
  if (entries.length === 0) return fail('nothing to save')
  if (id === null) return fail(idWhy === 'cli' ? 'could not run claude (it must be on the PATH)' : 'this plugin is not in the installed list (a folder load?)')
  try {
    const r: any = await $.process.run(['claude', 'plugin', 'configure', id, '--values-stdin'], {
      stdin: JSON.stringify(Object.fromEntries(entries)),
      timeoutMs: CLI_TIMEOUT_MS,
    })
    const out = String(r?.stdout ?? '')
    if (r?.exitCode === 0 && /saved|no configuration changes/i.test(out)) return { ok: true, id }
    const err = String(r?.stderr ?? '').trim().split('\n')[0] ?? ''
    return fail(err !== '' ? err : `the configure command failed (exit ${String(r?.exitCode)})`)
  } catch (e) {
    return fail(errorWhy(e, ...secrets))
  }
}

// ---- which server a stored secret belongs to ------------------------------------
// A stored secret cannot be cleared, so each one is tied (non-secret host in $.store) to the server it
// was made for and ignored for any other. The topic is rebound by Connect (a fresh one); the token never
// is, so after a host change it stays ignored. A host never recorded counts as unbound and is bound the
// first time a server is chosen or changed (see applyServer).
export const TOPIC_HOST_KEY = 'topic-host'
export const TOKEN_HOST_KEY = 'token-host'
// Set when a new topic could not be stored: the one still saved may have leaked (that is why a new one was
// asked for), so it is ignored, in every session that did not make the new one, until the person pastes
// the new topic and presses the "use the saved topic" button (or Connect phone succeeds).
export const REVOKED_KEY = 'topic-revoked'
export type Bindings = { topic?: string; token?: string; revoked?: boolean }

export async function readBindings($: any): Promise<Bindings> {
  const get = async (k: string): Promise<string | undefined> => {
    try {
      const v: unknown = await $.store.get(k)
      return typeof v === 'string' && v !== '' ? v : undefined
    } catch {
      return undefined
    }
  }
  return { topic: await get(TOPIC_HOST_KEY), token: await get(TOKEN_HOST_KEY), revoked: (await get(REVOKED_KEY)) === '1' }
}

export async function setTopicRevoked($: any, revoked: boolean): Promise<boolean> {
  try {
    await $.store.set(REVOKED_KEY, revoked ? '1' : '')
    return true
  } catch {
    return false
  }
}

export async function writeTopicHost($: any, host: string): Promise<boolean> {
  try {
    await $.store.set(TOPIC_HOST_KEY, host)
    return true
  } catch {
    return false
  }
}

// The ntfy topic and token usable for the current server: the ones made for another host are blanked.
export function effectiveSecrets(sec: PhoneSecrets, s: Pick<Settings, 'phone'>, b: Bindings): PhoneSecrets {
  const host = hostOf(s.phone.server)
  const ok = (bound?: string): boolean => bound === undefined || bound === host
  return { ...sec, ntfyTopic: ok(b.topic) ? sec.ntfyTopic : '', ntfyToken: ok(b.token) ? sec.ntfyToken : '' }
}

// The one place that decides which secrets a send, a test or the pane may use: what the session holds
// (options at load, or what it saved since), filtered by the server it was made for.
export async function effectiveFor($: any, ctx: Pick<SecretsCtx, 'secrets' | 'topicHost' | 'unsaved'>, s: Pick<Settings, 'phone'>): Promise<PhoneSecrets> {
  const b = await readBindings($)
  if (ctx.topicHost !== undefined) b.topic = ctx.topicHost
  const eff = effectiveSecrets(ctx.secrets, s, b)
  // A revoked stored topic is ignored, except the unsaved one this very session made and holds in memory.
  return b.revoked === true && ctx.unsaved !== true ? { ...eff, ntfyTopic: '' } : eff
}

// Sets the server. Stored secrets cannot be cleared, so a host change ties the ones that were never tied
// to the host they were used with (they are then ignored for the new one), and the first server ever chosen
// ties a topic or token entered at install time to itself. Order: bind, save the setting, then move the
// epoch (other sessions then drop what they loaded; the bindings already keep it from reaching the new
// host, so a failed bump is not fatal). If binding or saving fails the server is NOT changed and false is
// returned. The session's own epoch follows its own bump.
export async function applyServer($: any, ctx: Partial<SecretsCtx>, server: string): Promise<boolean> {
  const current = (await $.store.get('settings').catch(() => undefined)) as { phone?: { server?: unknown } } | undefined
  const before = typeof current?.phone?.server === 'string' ? hostOf(current.phone.server) : ''
  const after = hostOf(server)
  const bound = await readBindings($)
  const host = before !== '' ? before : after
  if (host !== '') {
    try {
      if (bound.topic === undefined) await $.store.set(TOPIC_HOST_KEY, host)
      if (bound.token === undefined) await $.store.set(TOKEN_HOST_KEY, host)
    } catch {
      return false
    }
  }
  // If the setting cannot be saved the server did not change: say so (the staged address stays for a retry).
  if (!(await patchSettingsChecked($, { phone: { server } }))) return false
  await clearPendingServer($)
  if (before !== '' && before !== after) {
    const n = await bumpEpoch($)
    if (n !== null) ctx.epoch = n
  }
  return true
}

// The person's decision that the secrets saved in the plugin options are for the server now in use (for
// example a token for a protected server, or a topic pasted by hand after a host change or a failed save).
// `which` ties only what the pane showed as ignored; by default both. The epoch moves first, so other open
// sessions drop what they loaded instead of starting to use it on this host; false (nothing changed) when
// that or the binding cannot be written. Tying the topic also lifts a revocation.
export async function retieSecrets($: any, ctx: Partial<SecretsCtx>, server: string, which: { topic: boolean; token: boolean } = { topic: true, token: true }): Promise<boolean> {
  const host = hostOf(server)
  if (host === '') return false
  const n = await bumpEpoch($)
  if (n === null) return false
  ctx.epoch = n
  try {
    if (which.topic) {
      await $.store.set(TOPIC_HOST_KEY, host)
      await $.store.set(REVOKED_KEY, '')
    }
    if (which.token) await $.store.set(TOKEN_HOST_KEY, host)
  } catch {
    return false
  }
  if (which.topic) {
    delete ctx.topicHost
    ctx.unsaved = false
  }
  return true
}
