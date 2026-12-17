// Settings schema, defaults, validation and persistence ($.store key "settings").

export type Lang = 'en' | 'es'
export type Level = 'all' | 'important' | 'off'
export type Kind = 'progress' | 'milestone' | 'question' | 'done' | 'error' | 'subagent'
export type EventKey = Kind | 'permissionReminder'
export type PhoneChannel = 'ntfy' | 'telegram'
export type PhoneContent = 'type' | 'summary'

export type Settings = {
  version: 1
  language: Lang
  level: Level
  events: Record<EventKey, boolean>
  minTurnSeconds: number
  progressGapSeconds: number
  permissionReminderMinutes: number
  quietHours: { enabled: boolean; start: string; end: string }
  muteUntil: number
  sounds: Record<Kind, string>
  milestones: string[]
  extraMilestones: string[]
  privacy: { hideProject: boolean }
  cleanup: { ttlMinutes: number; clearOnReturn: boolean; replaceProgress: boolean }
  phone: { enabled: boolean; channel: PhoneChannel; server: string; content: PhoneContent; events: Kind[] }
}

export const STORE_KEY = 'settings'
export const KINDS: readonly Kind[] = ['progress', 'milestone', 'question', 'done', 'error', 'subagent']
export const EVENT_KEYS: readonly EventKey[] = [...KINDS, 'permissionReminder']

// Generic "something real happened" commands. A command that mentions --dry-run or --help
// anywhere is not one (checked once in isMilestone, not inside each pattern).
const BODIES: readonly string[] = [
  String.raw`git\s+(?:-C\s+\S+\s+)?push\b`,
  String.raw`gh\s+pr\s+(?:create|merge)\b`,
  String.raw`gh\s+release\s+create\b`,
  String.raw`(?:npm|pnpm|yarn)\s+publish\b`,
  String.raw`cargo\s+publish\b`,
  String.raw`docker\s+push\b`,
  String.raw`(?:vercel|netlify|fly|flyctl)\s+deploy\b`,
  String.raw`kubectl\s+apply\b`,
  String.raw`terraform\s+apply\b`,
  String.raw`(?:rsync|scp)\b[^\n]*\s(?:[\w.-]+@)?[\w.-]+:\S*`,
]
export const DEFAULT_MILESTONES: readonly string[] = BODIES.map(b => String.raw`\b${b}`)

export const defaults = (): Settings => ({
  version: 1,
  language: 'en',
  level: 'all',
  events: { progress: true, milestone: true, question: true, done: true, error: true, subagent: true, permissionReminder: true },
  minTurnSeconds: 8,
  progressGapSeconds: 20,
  permissionReminderMinutes: 3,
  quietHours: { enabled: false, start: '22:00', end: '08:00' },
  muteUntil: 0,
  sounds: { question: 'Glass', done: 'Pop', error: 'Basso', milestone: '', progress: '', subagent: '' },
  milestones: [...DEFAULT_MILESTONES],
  extraMilestones: [],
  privacy: { hideProject: false },
  cleanup: { ttlMinutes: 30, clearOnReturn: true, replaceProgress: true },
  phone: { enabled: false, channel: 'ntfy', server: '', content: 'type', events: ['question', 'done', 'error'] },
})

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], dflt: T): T =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : dflt
const bool = (v: unknown, dflt: boolean): boolean => (typeof v === 'boolean' ? v : dflt)
const num = (v: unknown, dflt: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : dflt
const strList = (v: unknown, dflt: string[], maxItems = 50, maxLen = 300): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= maxLen).slice(0, maxItems) : dflt
const sound = (v: unknown, dflt: string): string => (typeof v === 'string' && /^[A-Za-z0-9 _-]{0,32}$/.test(v) ? v : dflt)

export const parseHHMM = (s: unknown): number | null => {
  const m = typeof s === 'string' ? /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s.trim()) : null
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}
const hhmm = (v: unknown, dflt: string): string => (parseHHMM(v) === null ? dflt : String(v).trim())

// A phone-push server must be https, host only (no credentials in the URL), with a real hostname:
// no backslash, percent-escapes, whitespace or userinfo, and what the URL parser reads as the host
// must be exactly what was written (so "https://evil.example\\.ntfy.sh" or "https://ntfy.sh%2eevil.example"
// can never pass for another host). A port is allowed.
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
export const isHttpsServer = (s: unknown): s is string => {
  if (typeof s !== 'string' || s.length > 200 || /[\\%\s]/.test(s)) return false
  const m = /^https:\/\/([^\s/?#@]+)(?:\/[^\s?#@]*)?$/.exec(s)
  if (!m) return false
  const hp = /^([^:]+)(?::(\d{1,5}))?$/.exec(m[1]!)
  if (!hp || !HOSTNAME.test(hp[1]!.toLowerCase())) return false
  try {
    const u = new URL(s)
    return u.protocol === 'https:' && u.username === '' && u.password === '' && u.hostname === hp[1]!.toLowerCase()
  } catch {
    return false
  }
}

export const isHttpUrl = (s: unknown): s is string => typeof s === 'string' && /^https?:\/\/[^\s/?#]+(?:\/[^\s?#]*)?$/.test(s)

// Stored value merged over defaults: unknown keys dropped, wrong types fall back.
export function normalize(raw: unknown): Settings {
  const d = defaults()
  if (!isObj(raw)) return d
  const ev = isObj(raw.events) ? raw.events : {}
  const q = isObj(raw.quietHours) ? raw.quietHours : {}
  const so = isObj(raw.sounds) ? raw.sounds : {}
  const pr = isObj(raw.privacy) ? raw.privacy : {}
  const cl = isObj(raw.cleanup) ? raw.cleanup : {}
  const ph = isObj(raw.phone) ? raw.phone : {}
  const events = { ...d.events }
  for (const k of EVENT_KEYS) events[k] = bool(ev[k], d.events[k])
  const sounds = { ...d.sounds }
  for (const k of KINDS) sounds[k] = sound(so[k], d.sounds[k])
  return {
    version: 1,
    language: oneOf(raw.language, ['en', 'es'] as const, d.language),
    level: oneOf(raw.level, ['all', 'important', 'off'] as const, d.level),
    events,
    minTurnSeconds: num(raw.minTurnSeconds, d.minTurnSeconds, 0, 3600),
    progressGapSeconds: num(raw.progressGapSeconds, d.progressGapSeconds, 0, 3600),
    permissionReminderMinutes: num(raw.permissionReminderMinutes, d.permissionReminderMinutes, 1, 120),
    quietHours: { enabled: bool(q.enabled, d.quietHours.enabled), start: hhmm(q.start, d.quietHours.start), end: hhmm(q.end, d.quietHours.end) },
    muteUntil: num(raw.muteUntil, 0, 0, 9_999_999_999_999),
    sounds,
    milestones: strList(raw.milestones, d.milestones),
    extraMilestones: strList(raw.extraMilestones, d.extraMilestones),
    privacy: { hideProject: bool(pr.hideProject, d.privacy.hideProject) },
    cleanup: {
      ttlMinutes: num(cl.ttlMinutes, d.cleanup.ttlMinutes, 0, 1440),
      clearOnReturn: bool(cl.clearOnReturn, d.cleanup.clearOnReturn),
      replaceProgress: bool(cl.replaceProgress, d.cleanup.replaceProgress),
    },
    phone: {
      enabled: bool(ph.enabled, d.phone.enabled),
      channel: oneOf(ph.channel, ['ntfy', 'telegram'] as const, d.phone.channel),
      server: isHttpsServer(ph.server) ? ph.server.replace(/\/+$/, '') : d.phone.server,
      content: oneOf(ph.content, ['type', 'summary'] as const, d.phone.content),
      events: Array.isArray(ph.events) ? ph.events.filter((x): x is Kind => (KINDS as readonly unknown[]).includes(x)) : d.phone.events,
    },
  }
}

// Never throws into the session.
export async function loadSettings($: any): Promise<Settings> {
  try {
    return normalize(await $.store.get(STORE_KEY))
  } catch {
    return defaults()
  }
}

export async function saveSettings($: any, s: Settings): Promise<boolean> {
  try {
    await $.store.set(STORE_KEY, normalize(s))
    return true
  } catch {
    return false
  }
}

// Compile milestone sources; an invalid regex is skipped, never thrown.
export function compileMilestones(sources: readonly string[]): RegExp[] {
  const out: RegExp[] = []
  for (const src of sources) {
    try {
      out.push(new RegExp(src))
    } catch {
      // ignored on purpose
    }
  }
  return out
}

// Only the first 4000 characters are looked at, so the work stays bounded whatever the command
// (a heredoc can be hundreds of KB).
const COMMAND_LIMIT = 4000
const DRY_RUN = /--(?:dry-run|help)\b/

export function isMilestone(command: unknown, s: Pick<Settings, 'milestones' | 'extraMilestones'>): boolean {
  if (typeof command !== 'string' || command === '') return false
  const cmd = command.slice(0, COMMAND_LIMIT)
  if (DRY_RUN.test(cmd)) return false
  return compileMilestones([...s.milestones, ...s.extraMilestones]).some(r => r.test(cmd))
}

// Local-time quiet hours; a window may wrap midnight (22:00 -> 08:00).
export function inQuietHours(nowMs: number, q: Settings['quietHours']): boolean {
  if (!q.enabled) return false
  const a = parseHHMM(q.start)
  const b = parseHHMM(q.end)
  if (a === null || b === null || a === b) return false
  const d = new Date(nowMs)
  const m = d.getHours() * 60 + d.getMinutes()
  return a < b ? m >= a && m < b : m >= a || m < b
}

type Patch<T> = { [K in keyof T]?: T[K] extends readonly unknown[] ? T[K] : T[K] extends object ? Patch<T[K]> : T[K] }

const merge = (base: any, patch: any): any => {
  if (!isObj(base) || !isObj(patch)) return patch === undefined ? base : patch
  const out: Record<string, unknown> = { ...base }
  for (const k of Object.keys(patch)) out[k] = isObj(base[k]) && isObj(patch[k]) ? merge(base[k], patch[k]) : patch[k]
  return out
}

// Partial change on top of the stored settings: validate, save, return.
// Shared by /belltower and the settings pane.
async function applyPatch($: any, patch: Patch<Settings>): Promise<{ settings: Settings; saved: boolean }> {
  const settings = normalize(merge(await loadSettings($), patch))
  return { settings, saved: await saveSettings($, settings) }
}

export async function patchSettings($: any, patch: Patch<Settings>): Promise<Settings> {
  return (await applyPatch($, patch)).settings
}

// Same, but says whether the change was really saved (false when the store refused it).
export async function patchSettingsChecked($: any, patch: Patch<Settings>): Promise<boolean> {
  return (await applyPatch($, patch)).saved
}
