import type { Register } from 'claude-code'
import { header, t } from './i18n'
import { openPane, registerPane } from './pane'
import { applyServer, buildPhonePayload, clearPendingServer, effectiveFor, phoneConfigured, phoneEpoch, phoneWanted, sendPhone, stageServer, type SecretsCtx } from './phone'
import { clean, firstLine, trailingQuestion } from './sanitize'
import { inQuietHours, isHttpsServer, isMilestone, KINDS, loadSettings, patchSettings, type Kind, type Lang, type Settings } from './settings'

export { clean, trailingQuestion } from './sanitize'
export { isMilestone, patchSettings } from './settings'

const SUBAGENT_MIN_MS = 30_000
const MUTE_CACHE_MS = 10_000
const SWEEP_EVERY_MS = 300_000
const APP_NAME = 'Belltower'
const APP_EXECUTABLE = 'belltower'
const INSTALL_TIMEOUT_MS = 180_000
const MAX_INFLIGHT = 4 // helper processes started by one session at the same time
const MAX_REMINDERS = 3 // permission reminders waiting at the same time
const MAX_PHONE_INFLIGHT = 4 // phone pushes of one session in flight (separate from the local helpers)
// The native `session.state` event is the backup for a permission prompt another plugin hides from this
// plugin's classic.Notification hook; it waits this long so the classic one (which has the prompt's text) goes first.
const PERM_BACKUP_DELAY_MS = 1500
// Commands that change what leaves the machine or what runs on it: only when the person asks.
const HUMAN_ONLY = new Set(['off', 'install-app', 'uninstall-app', 'phone', 'set', 'ttl'])
// A mute longer than this also needs the person (anyone can mute up to MUTE_MAX_MS, no more).
const MUTE_AUTO_MAX_MS = 7_200_000
const MUTE_MAX_MS = 86_400_000

// The session's tty: walk up the parent processes until one has a terminal.
const FIND_TTY =
  'p=$PPID; while [ "${p:-1}" -gt 1 ]; do t=$(ps -o tty= -p $p | tr -d " "); ' +
  'case $t in ttys*) echo /dev/$t; exit;; esac; p=$(ps -o ppid= -p $p | tr -d " "); done'
const TERMINALS: Record<string, string> = { Apple_Terminal: 'apple', 'iTerm.app': 'iterm', vscode: 'vscode', ghostty: 'ghostty', WarpTerminal: 'warp' }

type Session = {
  interactive: boolean; project: string; home: string; tty: string; term: string; id: string
  lastText: string; lastProgress: number; lastPost: number; permToken: number; pendingQuestion: boolean
  agentSeen: Map<string, number>; muteFile: { at: number; value: number }
  inflight: number; phoneInflight: number; reminders: number; sweeping: boolean; ended: boolean
  // permission prompt bookkeeping: who alerted for the current prompt, whether the engine says the session
  // waits on one, and which wait the delayed backup alert belongs to
  permBy: '' | 'classic' | 'state'; waitingPerm: boolean; waitToken: number
}
const fresh = (): Session => ({
  interactive: false, project: '', home: '', tty: '', term: 'other', id: '', lastText: '', lastProgress: 0, lastPost: 0,
  permToken: 0, pendingQuestion: false, agentSeen: new Map(), muteFile: { at: -Infinity, value: 0 },
  inflight: 0, phoneInflight: 0, reminders: 0, sweeping: false, ended: false,
  permBy: '', waitingPerm: false, waitToken: 0,
})
type Ctx = { S: Session } & SecretsCtx

// Another session may have changed the ntfy server or made a new topic. Secrets reach a session only
// when it loads, so this one cannot read the new values: before every phone send it compares the shared
// epoch and, if it moved, drops what it loaded and sends nothing to ntfy until it is restarted.
export async function syncPhoneSecrets($: any, ctx: Ctx | SecretsCtx): Promise<void> {
  const ep = await phoneEpoch($)
  if (ctx.epoch === undefined) {
    ctx.epoch = ep
    return
  }
  if (ep === ctx.epoch) return
  ctx.epoch = ep
  ctx.secrets.ntfyTopic = ''
  ctx.secrets.ntfyToken = ''
  ctx.topicHost = undefined
  ctx.unsaved = false
  ctx.dropped = true
}

// The phone push runs on its own, after the local notification, with its own cap: a slow server
// never holds back the notifications on this machine.
function pushToPhone($: any, ctx: Ctx, s: Settings, kind: Kind, lang: Lang, body: string): void {
  const { S } = ctx
  if (!phoneWanted(s, kind) || S.phoneInflight >= MAX_PHONE_INFLIGHT) return
  S.phoneInflight += 1
  void (async () => {
    try {
      await syncPhoneSecrets($, ctx)
      // Settings are read again after the sync: another session may have changed the server meanwhile.
      const cur = await loadSettings($)
      if (phoneWanted(cur, kind)) {
        const sec = await effectiveFor($, ctx, cur)
        if (phoneConfigured(cur, sec)) await sendPhone($, cur, sec, buildPhonePayload(kind, cur.language, cur, S.project, body))
      }
    } catch {
      // never disturbs the work
    } finally {
      S.phoneInflight -= 1
    }
  })()
}

async function seen($: any, S: Session, agentId: unknown): Promise<void> {
  if (typeof agentId === 'string' && !S.agentSeen.has(agentId)) S.agentSeen.set(agentId, await $.clock.now())
}

function pass(_: any, e: any, next: any) {
  return next(e)
}

// ---- pure decisions (exported for tests) ------------------------------------

export type Decision = { allow: boolean; silent: boolean }

export function decide(kind: Kind, s: Settings, now: number, muteFileMs: number, lastProgress: number, permissionReminder = false): Decision {
  const no: Decision = { allow: false, silent: false }
  if (s.level === 'off') return no
  if (s.level === 'important' && kind === 'progress') return no
  if (!s.events[permissionReminder ? 'permissionReminder' : kind]) return no
  if (now < Math.max(s.muteUntil, muteFileMs)) return no
  const quiet = inQuietHours(now, s.quietHours)
  if (quiet && kind !== 'question' && kind !== 'error') return no
  if (kind === 'progress' && now - lastProgress < s.progressGapSeconds * 1000) return no
  return { allow: true, silent: quiet }
}

// A mute lasts at most 24 hours; anything longer is not understood (null).
export function parseMuteDuration(arg: string, now: number): number | null {
  const a = arg.trim().toLowerCase()
  if (a === '') return now + 3_600_000
  if (a === 'tomorrow') {
    const d = new Date(now)
    d.setDate(d.getDate() + 1)
    d.setHours(8, 0, 0, 0)
    return Math.min(d.getTime(), now + MUTE_MAX_MS)
  }
  const m = /^(\d{1,4})\s*(m|min|h)$/.exec(a)
  if (!m) return null
  const ms = Number(m[1]) * (m[2] === 'h' ? 3_600_000 : 60_000)
  return ms <= 0 || ms > MUTE_MAX_MS ? null : now + ms
}

const stamp = (ms: number): string => {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}

export const appExecutable = (home: string): string => `${home}/Applications/${APP_NAME}.app/Contents/MacOS/${APP_EXECUTABLE}`

export async function appInstalled($: any, home: string): Promise<boolean> {
  try {
    return home !== '' && (await $.fs.exists(`${home}/Applications/${APP_NAME}.app`)) === true
  } catch {
    return false
  }
}

// One status block, reused by /belltower and the settings pane.
export async function buildStatusText($: any, s: Settings, now: number, home: string, muteFileMs = 0): Promise<string> {
  const l = s.language
  const until = Math.max(s.muteUntil, muteFileMs)
  const app = await appInstalled($, home)
  return [
    `${t(l, 'level')}: ${s.level}`,
    until > now ? t(l, 'muted', { t: stamp(until) }) : t(l, 'notMuted'),
    s.quietHours.enabled ? t(l, 'quiet', { start: s.quietHours.start, end: s.quietHours.end }) : t(l, 'quietOff'),
    s.phone.enabled ? t(l, 'phoneOn', { channel: s.phone.channel }) : t(l, 'phoneOff'),
    `${t(l, 'expire')}: ${s.cleanup.ttlMinutes === 0 ? t(l, 'expireNever') : `${s.cleanup.ttlMinutes} min`}`,
    t(l, 'app', { v: app ? t(l, 'appYes') : t(l, 'appNo') }),
    `${t(l, 'lang')}: ${s.language}`,
    t(l, 'usage'),
  ].join('\n')
}

// ---- delivery ---------------------------------------------------------------

export async function readMuteFile($: any, S: Session, now: number): Promise<number> {
  if (now - S.muteFile.at < MUTE_CACHE_MS) return S.muteFile.value
  let v = 0
  try {
    const n = Number(String(await $.fs.read(`${S.home}/Library/Application Support/${APP_NAME}/mute-until`)).trim())
    v = Number.isFinite(n) && n > 0 ? n : 0
  } catch {
    v = 0
  }
  S.muteFile = { at: now, value: v }
  return v
}

async function writeMuteFile($: any, S: Session, ms: number): Promise<void> {
  try {
    await $.fs.write(`${S.home}/Library/Application Support/${APP_NAME}/mute-until`, String(ms))
    S.muteFile = { at: -Infinity, value: 0 }
  } catch {
    // best effort: settings.muteUntil still applies
  }
}

// Runs the helper app with flags; only if installed. Best effort.
async function runApp($: any, S: Session, args: string[]): Promise<boolean> {
  try {
    if (S.home === '' || !(await appInstalled($, S.home))) return false
    const r = await $.process.run(['/usr/bin/open', '-g', '-n', `${S.home}/Applications/${APP_NAME}.app`, '--args', ...args], { timeoutMs: 5000 })
    return r.exitCode === 0
  } catch {
    return false
  }
}

async function deliverLocal($: any, S: Session, s: Settings, kind: Kind, title: string, sub: string, body: string, sound: string): Promise<void> {
  try {
    const group = S.id || 'claude'
    const args = ['--text', body, '--title', title, '--subtitle', sub]
    if (sound !== '') args.push('--sound', sound)
    if (S.tty !== '') args.push('--tty', S.tty)
    args.push('--term', S.term, '--group', group, '--ttl', String(s.cleanup.ttlMinutes))
    if (kind === 'progress' && s.cleanup.replaceProgress) args.push('--id', `progress-${group}`)
    if (await runApp($, S, args)) return
    // Progress notes only exist with the helper app: without it nothing replaces or expires them,
    // so they would pile up in Notification Center.
    if (kind === 'progress') return
    await $.process.run(
      [
        '/usr/bin/osascript',
        '-e', 'on run a',
        '-e', `display notification (item 1 of a) with title (item 2 of a) subtitle (item 3 of a)${sound !== '' ? ' sound name (item 4 of a)' : ''}`,
        '-e', 'end run',
        '--', body, title, sub, ...(sound !== '' ? [sound] : []),
      ],
      { timeoutMs: 5000 },
    )
  } catch {
    // a failing notification never disturbs the work
  }
}

const SESSION_MAX_AGE_MS = 86_400_000
const sessionDir = (S: Session): string => `${S.home}/Library/Application Support/${APP_NAME}/sessions`

// A small per-session state file (status, terminal, tty, timestamp). Never any response text and
// never the project name. Not written for non-interactive sessions or while the level is off.
async function writeSessionFile($: any, S: Session, s: Settings, status: string, head: string, now: number): Promise<void> {
  try {
    if (!S.interactive || S.ended || s.level === 'off') return
    if (S.home === '' || !/^[A-Za-z0-9_-]{1,80}$/.test(S.id)) return
    const dir = sessionDir(S)
    const doc = { sessionId: S.id, status, header: head, updatedAt: now, terminal: S.term, tty: S.tty }
    const json = JSON.stringify(doc)
    const final = `${dir}/${S.id}.json`
    const tmp = `${dir}/.${S.id}.tmp`
    try {
      // Write beside it and rename, so a reader never sees half a file.
      await $.fs.write(tmp, json)
      await $.fs.rename(tmp, final)
    } catch {
      await $.fs.remove(tmp).catch(() => undefined)
      await $.process.run(['/bin/sh', '-c', 'mkdir -p "$1" && printf %s "$2" > "$1/.$3.tmp" && mv "$1/.$3.tmp" "$1/$3"', 'sh', dir, json, `${S.id}.json`], { timeoutMs: 5000 })
    }
    // The session may have ended while the write was in flight: do not leave the file behind.
    if (S.ended) await $.fs.remove(final).catch(() => undefined)
  } catch {
    // best effort
  }
}

async function removeSessionFile($: any, S: Session): Promise<void> {
  S.ended = true
  try {
    if (S.home === '' || !/^[A-Za-z0-9_-]{1,80}$/.test(S.id)) return
    await $.fs.remove(`${sessionDir(S)}/${S.id}.json`)
  } catch {
    // already gone
  }
}

// Deletes session files nobody touched for 24 hours (sessions that ended without a clean exit).
export async function sweepSessionFiles($: any, S: Session, now: number): Promise<void> {
  try {
    if (S.home === '') return
    const dir = sessionDir(S)
    const entries: any[] = await $.fs.list(dir)
    for (const f of entries.slice(0, 500)) {
      if (f?.kind !== 'file' || !/^\.?[A-Za-z0-9_-]{1,80}\.(?:json|tmp)(?:\.tmp)?$/.test(String(f.name))) continue
      if (Number(f.mtimeMs) > 0 && now - Number(f.mtimeMs) > SESSION_MAX_AGE_MS) await $.fs.remove(`${dir}/${f.name}`).catch(() => undefined)
    }
  } catch {
    // nothing to sweep
  }
}

async function notify($: any, ctx: Ctx, kind: Kind, raw: string, opts: { reminder?: number; fallback?: string; force?: boolean; phone?: boolean } = {}): Promise<boolean> {
  const { S } = ctx
  try {
    if (!S.interactive && opts.force !== true) return false
    const s = await loadSettings($)
    const now: number = await $.clock.now()
    const d =
      opts.force === true
        ? { allow: true, silent: false }
        : decide(kind, s, now, await readMuteFile($, S, now), S.lastProgress, opts.reminder !== undefined)
    if (!d.allow) return false
    const lang: Lang = s.language
    const head = header(lang, kind)
    const body =
      opts.reminder !== undefined ? t(lang, 'stillWaiting', { n: opts.reminder }) : clean(raw, 170) || clean(opts.fallback ?? '', 170) || head
    if (S.inflight >= MAX_INFLIGHT) return false
    if (kind === 'progress') S.lastProgress = now
    S.lastPost = now
    if (kind === 'question') S.pendingQuestion = true
    const title = s.privacy.hideProject || S.project === '' ? t(lang, 'fallbackTitle') : `${S.project} · Claude Code`
    S.inflight += 1
    try {
      await deliverLocal($, S, s, kind, title, head, body, d.silent ? '' : s.sounds[kind])
    } finally {
      S.inflight -= 1
    }
    if (opts.phone !== false) pushToPhone($, ctx, s, kind, lang, body)
    if (kind === 'question') await writeSessionFile($, S, s, 'waiting', head, now)
    return true
  } catch {
    return false
  }
}

// One "Needs you" alert (and its reminder) for a permission prompt. `classic.Notification` carries the prompt's
// text, but another plugin's hook above ours may answer with `next.to(e, ...)` and skip ours, so the native
// `session.state` ("waiting" on a "permission prompt") backs it up. Whichever reports first alerts; the other
// stays quiet for that same prompt (permBy is cleared by the main conversation's next tool call, turn event or
// session end; sibling subagents' tool calls and busy/waiting flips do not clear it). Two classic notifications
// in a row each alert, as before. The state backup only exists if the session reports "waiting" on a permission
// prompt (it may report busy while background agents run).
async function permissionAlert($: any, ctx: Ctx, by: 'classic' | 'state', message: string): Promise<void> {
  const { S } = ctx
  if (by === 'state' ? S.permBy !== '' : S.permBy === 'state') return
  S.permBy = by
  const s = await loadSettings($)
  void notify($, ctx, 'question', message, { fallback: t(s.language, 'fallbackPermission') })
  const token = ++S.permToken
  const minutes = s.permissionReminderMinutes
  if (S.reminders < MAX_REMINDERS) {
    S.reminders += 1
    void (async () => {
      try {
        await $.clock.sleep(minutes * 60_000)
        if (S.permToken === token) await notify($, ctx, 'question', '', { reminder: minutes })
      } catch {
        // the reminder is optional
      } finally {
        S.reminders -= 1
      }
    })()
  }
}

// The engine's own word that the session waits on a permission prompt: alert after a short grace period if the
// classic hook has not (it never runs when another plugin skips it).
function permissionWait($: any, ctx: Ctx, e: any): void {
  const { S } = ctx
  const waiting = e?.status === 'waiting' && e?.waitingFor === 'permission prompt'
  if (!waiting) {
    S.waitingPerm = false
    S.waitToken += 1 // the pending backup is moot; permBy stays until a main-thread event (see touch)
    return
  }
  if (S.waitingPerm) return
  S.waitingPerm = true
  const mine = ++S.waitToken
  void (async () => {
    try {
      await $.clock.sleep(PERM_BACKUP_DELAY_MS)
      if (S.waitingPerm && S.waitToken === mine) await permissionAlert($, ctx, 'state', '')
    } catch {
      // the backup is optional
    }
  })()
}

function clearGroup($: any, S: Session): Promise<boolean> {
  return runApp($, S, ['--clear-group', S.id || 'claude'])
}

// A "Needs you" banner is stale once the person has answered (the session went on: a tool ran or the
// turn ended) or typed something. Same switch as coming back to the terminal (cleanup.clearOnReturn).
async function clearAnswered($: any, S: Session): Promise<void> {
  try {
    if (!S.pendingQuestion) return
    S.pendingQuestion = false
    if (S.interactive && (await loadSettings($)).cleanup.clearOnReturn) await clearGroup($, S)
  } catch {
    // best effort
  }
}

// Builds (or removes) the helper app with the script the mod ships. Never runs through a shell string.
export async function installApp($: any, uninstall: boolean): Promise<string> {
  const l = (await loadSettings($)).language
  const what = uninstall ? 'uninstall' : 'install'
  try {
    const argv = ['/bin/bash', `${String($.plugin.root)}/app/install.sh`, ...(uninstall ? ['--uninstall'] : [])]
    const r = await $.process.run(argv, { timeoutMs: INSTALL_TIMEOUT_MS })
    if (r?.exitCode === 0) return t(l, uninstall ? 'uninstallOk' : 'installOk')
    const lastLine = (v: unknown): string => String(v ?? '').trim().split('\n').filter(x => x.trim() !== '').pop() ?? ''
    return t(l, 'installFail', { what, why: clean(lastLine(r?.stderr) || lastLine(r?.stdout) || `exit ${r?.exitCode}`, 120) })
  } catch {
    return t(l, 'installFail', { what, why: 'error' })
  }
}

// ---- /belltower ----------------------------------------------------------------

// `human` is true for what the person typed (or pressed in the pane); a model, another session or a
// plugin gets false and is refused the commands in HUMAN_ONLY.
export async function runCommand($: any, ctx: Ctx, rawArgs: string, human: boolean): Promise<string> {
  const { S } = ctx
  const s = await loadSettings($)
  const l = s.language
  const words = rawArgs.trim().split(/\s+/).filter(w => w !== '')
  const cmd = (words[0] ?? '').toLowerCase()
  const now: number = await $.clock.now()
  if (HUMAN_ONLY.has(cmd) && !human) return t(l, 'humanOnly')
  if (cmd === '') return buildStatusText($, s, now, S.home, await readMuteFile($, S, now))
  if (cmd === 'all' || cmd === 'important' || cmd === 'off') {
    await patchSettings($, { level: cmd })
    return t(l, 'levelSet', { v: cmd })
  }
  if (cmd === 'mute') {
    const until = parseMuteDuration(words.slice(1).join(' '), now)
    if (until === null) return t(l, 'badArg') + t(l, 'usage')
    if (until - now > MUTE_AUTO_MAX_MS && !human) return t(l, 'humanOnly')
    await patchSettings($, { muteUntil: until })
    await writeMuteFile($, S, until)
    return t(l, 'muteSet', { t: stamp(until) })
  }
  if (cmd === 'unmute') {
    await patchSettings($, { muteUntil: 0 })
    await writeMuteFile($, S, 0)
    return t(l, 'unmuted')
  }
  if (cmd === 'clear') {
    await clearGroup($, S)
    return t(l, 'cleared')
  }
  if (cmd === 'ttl') {
    const n = Number(words[1])
    if (!/^\d{1,4}$/.test(words[1] ?? '') || n > 1440) return t(l, 'badArg') + t(l, 'usage')
    await patchSettings($, { cleanup: { ttlMinutes: n } })
    return n === 0 ? t(l, 'ttlNever') : t(l, 'ttlSet', { v: n })
  }
  if (cmd === 'test') {
    // Local test is free for anyone; the phone push only when the person typed it.
    await notify($, ctx, 'question', t(l, 'testBody'), { force: true, phone: human })
    return t(l, 'testSent')
  }
  if (cmd === 'phone' && (words[1] ?? '').toLowerCase() === 'server') {
    const arg = words[2] ?? ''
    if (arg === '') return s.phone.server === '' ? t(l, 'serverNone') : t(l, 'serverLine', { v: s.phone.server })
    if (arg.toLowerCase() === 'none') {
      // Same path as the pane: dropping the server also drops the topic and token made for it.
      return (await applyServer($, ctx, '')) ? t(l, 'serverCleared') : t(l, 'serverApplyFail')
    }
    if (words.length > 3 || !isHttpsServer(arg)) return t(l, 'badServer')
    // Only stages: the person confirms it in the settings pane (see phone.ts).
    const server = arg.replace(/\/+$/, '')
    await stageServer($, server)
    return t(l, 'serverStaged', { v: server })
  }
  if (cmd === 'phone' && (words[1] ?? '').toLowerCase() === 'test') {
    const payload = buildPhonePayload('question', l, { ...s, phone: { ...s.phone, content: 'type' } }, '', '')
    await syncPhoneSecrets($, ctx)
    const sec = await effectiveFor($, ctx, s)
    // This session dropped its topic because another session saved a new one: say that, not the generic "not configured".
    if (s.phone.channel === 'ntfy' && ctx.dropped === true && !sec.ntfyTopic) return t(l, 'topicElsewhere')
    const r = await sendPhone($, { phone: { ...s.phone, enabled: true } }, sec, { ...payload, text: `${payload.text} — ${t(l, 'testPhone')}` })
    return r.ok ? t(l, 'phoneTestOk') : t(l, 'phoneTestFail', { why: t(l, `phoneWhy_${r.reason ?? 'network'}` as 'phoneWhy_network') })
  }
  if (cmd === 'set') {
    const key = words[1] ?? ''
    const NUM: Record<string, [number, number]> = { minTurnSeconds: [0, 3600], progressGapSeconds: [0, 3600], permissionReminderMinutes: [1, 120] }
    if (key in NUM) {
      const n = Number(words[2])
      const [lo, hi] = NUM[key]!
      if (!/^\d{1,4}$/.test(words[2] ?? '') || n < lo || n > hi) return t(l, 'badArg') + t(l, 'usage')
      await patchSettings($, { [key]: n })
      return t(l, 'setOk', { k: key, v: n })
    }
    const kind = (words[2] ?? '').toLowerCase() as Kind
    if (key === 'sound' && KINDS.includes(kind) && /^[A-Za-z0-9_-]{1,32}$/.test(words[3] ?? '')) {
      const v = (words[3] ?? '').toLowerCase() === 'none' ? '' : (words[3] ?? '')
      await patchSettings($, { sounds: { [kind]: v } })
      return t(l, 'setOk', { k: `sound ${kind}`, v: v === '' ? 'none' : v })
    }
    return t(l, 'badArg') + t(l, 'usage')
  }
  if (cmd === 'lang') {
    const v = (words[1] ?? '').toLowerCase()
    if (v !== 'en' && v !== 'es') return t(l, 'badArg') + t(l, 'usage')
    await patchSettings($, { language: v })
    return t(v, 'langSet', { v })
  }
  if (cmd === 'install-app' || cmd === 'uninstall-app') return installApp($, cmd === 'uninstall-app')
  if (cmd === 'settings') {
    if (await openPane($, ctx)) return t(l, 'paneTitle')
    return buildStatusText($, s, now, S.home, await readMuteFile($, S, now))
  }
  return t(l, 'badArg') + t(l, 'usage')
}

// ---- wiring -----------------------------------------------------------------

export const register: Register = (on, options) => {
  const S = fresh()
  const o = (options ?? {}) as Record<string, unknown>
  const str = (k: string): string => (typeof o[k] === 'string' ? (o[k] as string).trim() : '')
  const ctx: Ctx = {
    S,
    secrets: { ntfyTopic: str('ntfyTopic'), ntfyToken: str('ntfyToken'), telegramBotToken: str('telegramBotToken'), telegramChatId: str('telegramChatId') },
  }
  registerPane(on, ctx)
  // Any tool call (a subagent's too) cancels a pending "still waiting" reminder. Only the main conversation's own
  // events (its tool calls, turn start/end, session end) clear permBy: a sibling subagent's tool call, or the
  // session state flipping busy and back, is not the person answering this prompt.
  const touch = (mainThread = true): void => {
    S.permToken += 1
    if (mainThread) S.permBy = '' // the person is past the previous prompt
  }

  on('session.start', async ($: any, e: any, next: any) => {
    // First thing: the epoch this session's loaded secrets belong to (the later it is read, the longer the window
    // in which another session's new topic could be taken as this session's own).
    ctx.epoch = await phoneEpoch($)
    S.interactive = e.isInteractive === true
    S.ended = false
    S.project = String(e.cwd ?? '').split('/').filter(Boolean).pop() ?? ''
    S.home = (await $.env.get('HOME').catch(() => undefined)) ?? ''
    S.term = TERMINALS[String((await $.env.get('TERM_PROGRAM').catch(() => undefined)) ?? '')] ?? 'other'
    S.id = String((await $.session.id().catch(() => undefined)) ?? '').replace(/[^A-Za-z0-9_-]/g, '') || `s${Date.now().toString(36)}`
    const tty = await $.process.run(['/bin/sh', '-c', FIND_TTY], { timeoutMs: 5000 }).catch(() => undefined)
    const line = String(tty?.stdout ?? '').trim()
    S.tty = /^\/dev\/ttys\d+$/.test(line) ? line : ''
    await $.command.register({ name: 'belltower', description: 'Belltower notifications: /belltower all|important|off | mute | unmute | clear | ttl | test | phone server <url> | phone test | lang | set | settings | install-app | uninstall-app' }).catch(() => undefined)
    void sweepSessionFiles($, S, await $.clock.now())
    // Sweep expired notifications, but only while this session posted within the ttl window.
    if (S.interactive && !S.sweeping) {
      S.sweeping = true
      $.clock.every(SWEEP_EVERY_MS, () => {
        void (async () => {
          try {
            const ttl = (await loadSettings($)).cleanup.ttlMinutes
            const now: number = await $.clock.now()
            if (ttl > 0 && S.lastPost > 0 && now - S.lastPost < ttl * 60_000) await runApp($, S, ['--sweep'])
          } catch {
            // best effort
          }
        })()
      })
    }
    return next(e)
  }).catch(pass)

  on('command.run', { command: 'belltower' }, async ($: any, e: any) => {
    try {
      // Only the person's own Enter (or the remote-control bridge) counts as the person asking.
      const kind = e.origin?.kind
      return { text: await runCommand($, ctx, String(e.args ?? ''), kind === 'composer' || kind === 'bridge') }
    } catch {
      return { text: t('en', 'usage') }
    }
  }).catch(pass)

  // The person is back at this session: its notifications are stale.
  on('prompt.submit', async ($: any, e: any, next: any) => {
    try {
      if (e.agentId === undefined && S.interactive && (await loadSettings($)).cleanup.clearOnReturn) await clearGroup($, S)
      if (e.agentId === undefined) S.pendingQuestion = false
    } catch {
      // best effort
    }
    return next(e)
  }).catch(pass)

  on('turn.start', async ($: any, e: any, next: any) => {
    if (e.agentId === undefined) {
      touch()
      S.lastText = ''
      const s = await loadSettings($)
      void writeSessionFile($, S, s, 'working', header(s.language, 'progress'), await $.clock.now())
    } else await seen($, S, e.agentId)
    return next(e)
  }).catch(pass)

  // What Claude says along the way: kept, and sent when tool work follows.
  on('session.append', { door: 'response' }, async ($: any, e: any, next: any) => {
    if (e.agentId === undefined) {
      const text = (e.message?.content ?? []).map((b: any) => (b?.type === 'text' ? String(b.text) : '')).join('\n').trim()
      if (text !== '') S.lastText = text
    } else await seen($, S, e.agentId)
    return next(e)
  }).catch(pass)

  on('tool.call', async ($: any, e: any, next: any) => {
    touch(e.agentId === undefined)
    if (e.agentId !== undefined) {
      await seen($, S, e.agentId)
      return next(e)
    }
    const previous = S.lastText
    S.lastText = ''
    await clearAnswered($, S)
    if (e.tool === 'AskUserQuestion') {
      const q = e.questions?.[0]?.question
      void notify($, ctx, 'question', typeof q === 'string' ? q : '', { fallback: t((await loadSettings($)).language, 'fallbackQuestion') })
      return next(e)
    }
    if (previous !== '') void notify($, ctx, 'progress', previous)
    const ran: any = await next(e)
    if (e.tool === 'Bash' && ran?.deny === undefined && ran?.isError !== true) {
      const s = await loadSettings($)
      if (isMilestone(e.command, s)) void notify($, ctx, 'milestone', String(e.description ?? ''), { fallback: t(s.language, 'fallbackMilestone') })
    }
    return ran
  }).catch(pass)

  on('classic.Notification', async ($: any, e: any, next: any) => {
    if (e.notification_type === 'permission_prompt') await permissionAlert($, ctx, 'classic', String(e.message ?? ''))
    return next(e)
  }).catch(pass)

  // Observe only: a backup for classic.Notification (see permissionAlert).
  on('session.state', async ($: any, e: any, next: any) => {
    try {
      permissionWait($, ctx, e)
    } catch {
      // never disturbs the work
    }
    return next(e)
  }).catch(pass)

  on('turn.complete', async ($: any, e: any, next: any) => {
    if (e.agentId === undefined) {
      touch()
      S.lastText = ''
      const s = await loadSettings($)
      const now: number = await $.clock.now()
      const answer = String(e.answer ?? '')
      await clearAnswered($, S)
      if (e.isAborted !== true) {
        const question = trailingQuestion(answer)
        if (e.reason === 'error' || e.reason === 'refusal') void notify($, ctx, 'error', answer, { fallback: t(s.language, 'fallbackError') })
        else if (question !== null) void notify($, ctx, 'question', question)
        else if (Number(e.durationMs) >= s.minTurnSeconds * 1000) void notify($, ctx, 'done', answer)
      }
      void writeSessionFile($, S, s, 'idle', header(s.language, 'done'), now)
    }
    return next(e)
  }).catch(pass)

  // Only the main conversation's own agents; never nested ones.
  on('agent.report', async ($: any, e: any, next: any) => {
    try {
      if (e.parentAgentId === undefined && (e.status === 'completed' || e.status === 'failed')) {
        const start = S.agentSeen.get(String(e.agentId))
        S.agentSeen.delete(String(e.agentId))
        const took = start === undefined ? undefined : (await $.clock.now()) - start
        if (took === undefined || took >= SUBAGENT_MIN_MS) {
          void notify($, ctx, 'subagent', `${clean(String(e.subagentType ?? ''), 40)}: ${firstLine(e.text, 120)}`)
        }
      }
    } catch {
      // never disturbs the work
    }
    return next(e)
  }).catch(pass)

  on('session.end', async ($: any, e: any, next: any) => {
    touch()
    try {
      await removeSessionFile($, S)
    } catch {
      // best effort
    }
    return next(e)
  }).catch(pass)
}
