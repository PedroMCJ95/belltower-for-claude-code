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
// A nonce in the shared store that changes whenever the server (host) changes. Every session
// compares it before sending and drops the topic and token it cached if it moved.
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

// Moves the shared epoch: every other open session then drops the topic and the token it cached and
// reads the current ones before its next send. Returns the new value, or null when it could not be set.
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

// ---- the plugin's /config rows (secrets) --------------------------------------
// A plugin's userConfig field is a /config row keyed `<owner>.<field>`. The owner is the loader's id for
// the plugin (`<name>@<marketplace>` when installed, `<name>@inline` by --plugin-dir), not always the bare
// manifest name, so the key is never built by hand: it is looked up in $.config.list().
export type SecretField = 'ntfyTopic' | 'ntfyToken' | 'telegramBotToken' | 'telegramChatId'
export type SecretSet = { ok: true } | { ok: false; why: string; locked: boolean; label: string }

// One list() per operation: callers that touch several fields fetch the rows once and pass them in.
export async function listConfigRows($: any): Promise<any[]> {
  try {
    const rows: any = await $.config.list()
    return Array.isArray(rows) ? rows : []
  } catch {
    return []
  }
}

// The row of `field` owned by this plugin, or undefined. Matches the owner part of the key (before
// `.field`) or the row's provider against the bare name, `<name>@<anything>`.
export function findSecretRow(rows: any[], pluginName: string, field: string): any | undefined {
  const owns = (id: unknown): boolean => typeof id === 'string' && (id === pluginName || id.startsWith(`${pluginName}@`))
  const suffix = `.${field}`
  const mine = rows.filter(r => typeof r?.key === 'string' && r.key.endsWith(suffix))
  return (
    mine.find(r => owns(r.key.slice(0, -suffix.length))) ??
    mine.find(r => owns(r?.provider?.plugin))
  )
}

// The message of a thrown value, with the secret removed and anything secret-looking masked.
export function errorWhy(e: unknown, secret = ''): string {
  let m = e instanceof Error ? e.message : typeof e === 'string' ? e : ''
  if (secret !== '') m = m.split(secret).join('')
  m = clean(m, 120).trim()
  return m === '' ? 'unknown error' : m
}

// Writes one secret through $.config.set on the row found in the list. Never throws; the reason never
// contains the value.
export async function setSecret($: any, field: SecretField, value: string, rows?: any[]): Promise<SecretSet> {
  const row = findSecretRow(rows ?? (await listConfigRows($)), $.plugin.name, field)
  const label = typeof row?.label === 'string' && row.label !== '' ? row.label : field
  if (row === undefined) return { ok: false, why: `no /config row for ${field} (is the plugin enabled?)`, locked: false, label }
  if (row.isLocked === true) return { ok: false, why: 'locked by policy', locked: true, label }
  try {
    const r: any = await $.config.set({ key: row.key, value })
    if (r?.deny !== undefined) return { ok: false, why: errorWhy(String(r.deny), value), locked: false, label }
    return { ok: true }
  } catch (e) {
    return { ok: false, why: errorWhy(e, value), locked: false, label }
  }
}

// Sets the server. When the host changes away from a previous host, the stored ntfy topic and token
// are cleared (they were made for the old host and must never reach the new one). If either cannot be
// cleared, or the new server cannot be saved, the server is NOT changed and false is returned. On success the epoch moves (before the
// server does), so other sessions drop the secrets they cached. The first server ever chosen (there
// was none before) keeps a topic or token already entered at install time: nothing ever left the
// machine, so there is nothing to protect yet.
export async function applyServer($: any, secrets: PhoneSecrets, server: string): Promise<boolean> {
  const current = (await $.store.get('settings').catch(() => undefined)) as { phone?: { server?: unknown } } | undefined
  const before = typeof current?.phone?.server === 'string' ? hostOf(current.phone.server) : ''
  if (before !== '' && before !== hostOf(server)) {
    let ok = true
    const rows = await listConfigRows($)
    for (const f of ['ntfyTopic', 'ntfyToken'] as const) {
      if ((await setSecret($, f, '', rows)).ok) secrets[f] = ''
      else ok = false
    }
    if (!ok) return false
    if ((await bumpEpoch($)) === null) return false
  }
  // If the setting cannot be saved the server did not change: say so (the staged address stays for a retry).
  if (!(await patchSettingsChecked($, { phone: { server } }))) return false
  await clearPendingServer($)
  return true
}
