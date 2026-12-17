// The settings pane (/belltower settings): status, controls, phone connection with
// a QR code. Settings live in $.store (shared by all sessions) and are changed
// through the same helpers as /belltower; secrets go through $.config.set.
import type { Register } from 'claude-code'
import { t } from './i18n'
import { applyServer, bumpEpoch, clearPendingServer, findSecretRow, hostOf, listConfigRows, pendingServer, pendingServerInfo, PENDING_TTL_MS, setSecret, type PhoneSecrets } from './phone'
import { encodeQr, toHalfBlocks } from './qr'
import { appExecutable, appInstalled, buildStatusText, installApp, readMuteFile, runCommand } from './register'
import { clean } from './sanitize'
import { EVENT_KEYS, isHttpUrl, loadSettings, patchSettings, type EventKey, type Settings } from './settings'

export const PANE_ID = 'belltower-settings'
const UI_KEY = 'pane-ui'
const QUIET_PRESETS: readonly (readonly [string, string])[] = [['22:00', '08:00'], ['23:00', '07:00'], ['00:00', '09:00']]
const TTLS: readonly number[] = [0, 15, 30, 60, 240]
const SECRET_FIELDS = ['ntfyTopic', 'ntfyToken', 'telegramBotToken', 'telegramChatId'] as const
const PLAIN_SECRET = /^[A-Za-z0-9:_@-]*$/ // a masked value from the settings list never matches

// manualTopic: a topic made here that /config could not take; it lives in memory only until the person pastes it into /config.
export type PaneCtx = { S: any; secrets: PhoneSecrets; epoch?: string; manualTopic?: string }
type UiState = { reveal: boolean; revealAt: number; note: string; perm: string }
const REVEAL_MS = 30_000 // the topic and the QR hide themselves after this long

function pass(_: any, e: any, next: any) {
  return next(e)
}

// ---- small pure helpers (exported for tests) ----------------------------------

export const nextTtl = (cur: number): number => {
  const i = TTLS.indexOf(cur)
  return i >= 0 ? TTLS[(i + 1) % TTLS.length]! : (TTLS.find(x => x > cur) ?? 0)
}
export const nextPreset = (q: { start: string; end: string }): readonly [string, string] => {
  const i = QUIET_PRESETS.findIndex(([a, b]) => a === q.start && b === q.end)
  return QUIET_PRESETS[(i + 1) % QUIET_PRESETS.length]!
}
// All but the last four characters hidden; short values fully hidden.
export const maskSecret = (v: string): string =>
  v.length < 8 ? '••••' : '•'.repeat(Math.min(v.length - 4, 12)) + v.slice(-4)

// 128 bits from the runtime's secure random source; never a weaker fallback.
export function newTopic(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return 'cc-' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

export function subscribeUrls(server: string, topic: string): { http: string; ntfy: string } | null {
  if (!isHttpUrl(server) || !/^[A-Za-z0-9_-]{1,64}$/.test(topic)) return null
  try {
    return { http: `${server.replace(/\/+$/, '')}/${topic}`, ntfy: `ntfy://${new URL(server).host}/${topic}` }
  } catch {
    return null
  }
}

// ---- pane-only state ($.store "pane-ui"; never holds a secret) -------------------

async function loadUi($: any): Promise<UiState> {
  try {
    const v: any = await $.store.get(UI_KEY)
    const revealAt = typeof v?.revealAt === 'number' ? v.revealAt : 0
    const reveal = v?.reveal === true && revealAt > 0 && (await $.clock.now()) - revealAt < REVEAL_MS
    return { reveal, revealAt, note: typeof v?.note === 'string' ? v.note : '', perm: typeof v?.perm === 'string' ? v.perm : '' }
  } catch {
    return { reveal: false, revealAt: 0, note: '', perm: '' }
  }
}
async function patchUi($: any, p: Partial<UiState>): Promise<void> {
  try {
    await $.store.set(UI_KEY, { ...(await loadUi($)), ...p })
  } catch {
    // cosmetic state only
  }
}

// Shows the topic and the QR for 30 seconds, then hides them again (also if nobody redraws).
async function revealNow($: any): Promise<void> {
  const at: number = await $.clock.now()
  await patchUi($, { reveal: true, revealAt: at })
  void (async () => {
    try {
      await $.clock.sleep(REVEAL_MS + 500)
      const raw: any = await $.store.get(UI_KEY)
      if (raw?.reveal === true && raw.revealAt === at) {
        await patchUi($, { reveal: false })
        await $.ui.invalidate('ui.render')
      }
    } catch {
      // cosmetic
    }
  })()
}

// Runs one control's work, keeps its one-line result and redraws. Never throws.
async function act($: any, run: () => Promise<string | void>): Promise<void> {
  let note = ''
  try {
    const r = await run()
    note = typeof r === 'string' ? r : ''
  } catch {
    note = ''
  }
  await patchUi($, { note })
  try {
    await $.ui.invalidate('ui.render')
  } catch {
    // a redraw is optional
  }
}

// Picks up values changed in /config without a reload. A masked value is ignored. Returns true when
// a value differs from what this session had cached.
export async function refreshSecrets($: any, ctx: PaneCtx): Promise<boolean> {
  let changed = false
  try {
    const rows = await listConfigRows($)
    for (const f of SECRET_FIELDS) {
      const row = findSecretRow(rows, $.plugin.name, f)
      if (row && typeof row.value === 'string' && PLAIN_SECRET.test(row.value.trim())) {
        const v = row.value.trim()
        if (v === '') continue // /config may list a sensitive row empty or masked: never wipe the cached value with it
        if (ctx.secrets[f] !== v) {
          ctx.secrets[f] = v
          changed = true
        }
        if (f === 'ntfyTopic' && ctx.manualTopic !== undefined && v === ctx.manualTopic) delete ctx.manualTopic
      }
    }
  } catch {
    // keep what the session started with
  }
  return changed
}

// The pane picks up a topic or token changed in /config (ntfy or Telegram): when it differs from what
// this session had, the other open sessions must reload theirs too.
async function refreshAndAnnounce($: any, ctx: PaneCtx): Promise<void> {
  if (await refreshSecrets($, ctx)) {
    const n = await bumpEpoch($)
    if (n !== null) ctx.epoch = n
  }
}

async function checkPermission($: any, ctx: PaneCtx): Promise<string> {
  try {
    if (!(await appInstalled($, ctx.S.home))) return ''
    const r = await $.process.run([appExecutable(ctx.S.home), '--check'], { timeoutMs: 5000 })
    const word = String(r?.stdout ?? '').trim().split('\n').pop() ?? ''
    return /^[A-Za-z]{1,20}$/.test(word) ? word : ''
  } catch {
    return ''
  }
}

async function connectPhone($: any, ctx: PaneCtx): Promise<string> {
  const st = await loadSettings($)
  const l = st.language
  if (st.phone.server === '') return t(l, 'serverFirst')
  const topic = newTopic()
  const r = await setSecret($, 'ntfyTopic', topic)
  if (!r.ok) {
    if (r.locked) return t(l, 'connectFail', { why: r.why })
    // /config would not take it from a plugin (or the row is not there): the pane shows the topic once
    // (masked unless Reveal) and says which /config row to paste it into. Memory only, never the store.
    ctx.manualTopic = topic
    await patchUi($, { reveal: false, revealAt: 0 })
    return t(l, 'connectManual', { why: r.why, row: r.label })
  }
  delete ctx.manualTopic
  ctx.secrets.ntfyTopic = topic
  // A new topic (the remedy for a leaked one) must reach every open session: they drop the old one.
  const n = await bumpEpoch($)
  if (n !== null) ctx.epoch = n
  await patchSettings($, { phone: { enabled: true, channel: 'ntfy' } })
  await revealNow($)
  return t(l, 'connected')
}

// Opens the pane; false where no surface places panes (the caller then answers with text).
export async function openPane($: any, ctx: PaneCtx): Promise<boolean> {
  try {
    await refreshAndAnnounce($, ctx)
    const s = await loadSettings($)
    await patchUi($, { reveal: false, revealAt: 0, note: '', perm: await checkPermission($, ctx) })
    const r: any = await $.ui.open({ id: PANE_ID, title: t(s.language, 'paneTitle'), focus: true, closeOnEscape: true })
    return r?.isPlaced === true
  } catch {
    return false
  }
}

// ---- drawing ------------------------------------------------------------------

type Item = { key: string; label: string; press: () => Promise<void> }
const mark = (on: boolean, text: string): string => `${on ? '●' : '○'} ${text}`

function row(Box: any, Button: any, items: Item[]): any {
  return (
    <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
      {items.map(i => (
        <Button key={i.key} onPress={i.press}>
          {i.label}
        </Button>
      ))}
    </Box>
  )
}

export function registerPane(on: Parameters<Register>[0], ctx: PaneCtx): void {
  on('ui.render', { component: 'Pane', requestId: PANE_ID }, async ($: any, e: any) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    await refreshAndAnnounce($, ctx)
    const s = await loadSettings($)
    const ui = await loadUi($)
    const pendingInfo = await pendingServerInfo($)
    const pending = pendingInfo?.server ?? ''
    const l = s.language
    const now: number = await $.clock.now()
    const home = ctx.S.home
    const installed = await appInstalled($, home)
    const status = (await buildStatusText($, s, now, home, await readMuteFile($, ctx.S, now))).split('\n').slice(0, -1)
    const sec = ctx.secrets
    const cmd = (args: string): (() => Promise<void>) => () => act($, () => runCommand($, ctx, args, true))
    const set = (patch: any): (() => Promise<void>) => () => act($, async () => void (await patchSettings($, patch)))

    const level: Item[] = (['all', 'important', 'off'] as const).map(v => ({
      key: `level-${v}`, label: mark(s.level === v, t(l, v === 'all' ? 'lvAll' : v === 'important' ? 'lvImportant' : 'lvOff')), press: cmd(v),
    }))
    const events: Item[] = EVENT_KEYS.map((k: EventKey) => ({
      key: `ev-${k}`, label: mark(s.events[k], t(l, `ev_${k}` as 'ev_done')), press: set({ events: { [k]: !s.events[k] } }),
    }))
    const mute: Item[] = [
      { key: 'mute-30', label: t(l, 'mute30'), press: cmd('mute 30m') },
      { key: 'mute-60', label: t(l, 'mute60'), press: cmd('mute 1h') },
      { key: 'mute-off', label: t(l, 'unmute'), press: cmd('unmute') },
    ]
    const preset = nextPreset(s.quietHours)
    const quiet: Item[] = [
      { key: 'quiet-toggle', label: mark(s.quietHours.enabled, t(l, 'quietToggle')), press: set({ quietHours: { enabled: !s.quietHours.enabled } }) },
      { key: 'quiet-preset', label: `${s.quietHours.start}-${s.quietHours.end} » ${t(l, 'quietPreset')}`, press: set({ quietHours: { start: preset[0], end: preset[1] } }) },
    ]
    const expire: Item[] = [
      { key: 'ttl-cycle', label: s.cleanup.ttlMinutes === 0 ? t(l, 'expireNever') : `${s.cleanup.ttlMinutes} min`, press: cmd(`ttl ${nextTtl(s.cleanup.ttlMinutes)}`) },
      { key: 'clear-on-return', label: mark(s.cleanup.clearOnReturn, t(l, 'btnClearOnReturn')), press: set({ cleanup: { clearOnReturn: !s.cleanup.clearOnReturn } }) },
      { key: 'replace-progress', label: mark(s.cleanup.replaceProgress, t(l, 'btnReplaceProgress')), press: set({ cleanup: { replaceProgress: !s.cleanup.replaceProgress } }) },
    ]
    const other: Item[] = [
      { key: 'lang', label: t(l, 'btnLang', { v: l }), press: cmd(`lang ${l === 'en' ? 'es' : 'en'}`) },
      { key: 'hide-project', label: mark(s.privacy.hideProject, t(l, 'btnHideProject')), press: set({ privacy: { hideProject: !s.privacy.hideProject } }) },
      { key: 'test', label: t(l, 'btnTest'), press: cmd('test') },
      { key: 'clear', label: t(l, 'btnClear'), press: cmd('clear') },
    ]

    const topic = sec.ntfyTopic || ctx.manualTopic || ''
    const urls = subscribeUrls(s.phone.server, topic)
    const qr = ui.reveal && urls !== null ? encodeQr(urls.http) : null
    const phone: Item[] = [
      { key: 'phone-enabled', label: mark(s.phone.enabled, t(l, 'phoneEnabled')), press: set({ phone: { enabled: !s.phone.enabled } }) },
      { key: 'phone-channel', label: t(l, 'phoneChannel', { v: s.phone.channel }), press: set({ phone: { channel: s.phone.channel === 'ntfy' ? 'telegram' : 'ntfy' } }) },
      {
        key: 'phone-content',
        label: t(l, 'phoneContent', { v: t(l, s.phone.content === 'type' ? 'contentType' : 'contentSummary') }),
        press: set({ phone: { content: s.phone.content === 'type' ? 'summary' : 'type' } }),
      },
      { key: 'phone-test', label: t(l, 'btnPhoneTest'), press: cmd('phone test') },
    ]
    const serverChoice: Item[] = [
      { key: 'server-public', label: t(l, 'btnUsePublicNtfy'), press: () => act($, async () => ((await applyServer($, ctx.secrets, 'https://ntfy.sh')) ? t(l, 'publicServerSet') : t(l, 'serverApplyFail'))) },
      { key: 'server-own', label: t(l, 'btnUseOwnNtfy'), press: () => act($, async () => t(l, 'ownServerHelp')) },
    ]
    const serverChange: Item[] = [
      { key: 'server-change', label: t(l, 'btnChangeServer'), press: () => act($, async () => ((await applyServer($, ctx.secrets, '')) ? t(l, 'serverCleared') : t(l, 'serverApplyFail'))) },
    ]
    const pendingItems: Item[] = [
      { key: 'server-confirm', label: t(l, 'btnConfirmServer'), press: () => act($, async () => {
        // Applies exactly what the pane showed, and only while that is still what is staged (and fresh).
        if (pending === '' || (await pendingServer($)) !== pending) return t(l, 'serverChanged')
        return (await applyServer($, ctx.secrets, pending)) ? t(l, 'serverConfirmed', { v: pending }) : t(l, 'serverApplyFail')
      }) },
      { key: 'server-cancel', label: t(l, 'btnCancelServer'), press: () => act($, async () => { await clearPendingServer($); return t(l, 'serverCancelled') }) },
    ]
    const ntfy: Item[] = [
      { key: 'phone-connect', label: t(l, topic === '' ? 'btnConnect' : 'btnReconnect'), press: () => act($, () => connectPhone($, ctx)) },
      ...(topic === '' ? [] : [{ key: 'phone-reveal', label: t(l, ui.reveal ? 'btnHide' : 'btnReveal'), press: () => act($, async () => void (ui.reveal ? await patchUi($, { reveal: false }) : await revealNow($))) }]),
    ]
    const install: Item[] = [
      installed
        ? { key: 'uninstall-app', label: t(l, 'btnUninstall'), press: () => act($, async () => installApp($, true)) }
        : { key: 'install-app', label: t(l, 'btnInstall'), press: () => act($, async () => {
            await patchUi($, { note: t(l, 'installRunning') })
            const r = await installApp($, false)
            await patchUi($, { perm: await checkPermission($, ctx) })
            return r
          }) },
      { key: 'refresh', label: t(l, 'btnRefresh'), press: () => act($, async () => void (await patchUi($, { perm: await checkPermission($, ctx) }))) },
    ]
    const head = (text: string): any => (
      <Text bold>{text}</Text>
    )
    const body = (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          {head(t(l, 'secStatus'))}
          {status.map(line => (
            <Text>{line}</Text>
          ))}
          {installed ? <Text>{t(l, 'permission', { v: ui.perm === '' ? t(l, 'permUnknown') : ui.perm })}</Text> : <Text>{t(l, 'appMissingLine')}</Text>}
          {row(Box, Button, install)}
          {ui.note !== '' && <Text dimColor>{ui.note}</Text>}
        </Box>
        <Box flexDirection="column">
          {head(t(l, 'secLocal'))}
          <Text dimColor>{t(l, 'lblLevel')}</Text>
          {row(Box, Button, level)}
          <Text dimColor>{t(l, 'lblEvents')}</Text>
          {row(Box, Button, events)}
          <Text dimColor>{t(l, 'lblMute')}</Text>
          {row(Box, Button, mute)}
          <Text dimColor>{t(l, 'lblQuiet')}</Text>
          {row(Box, Button, quiet)}
          <Text dimColor>{t(l, 'lblExpire')}</Text>
          {row(Box, Button, expire)}
          <Text dimColor>{t(l, 'lblOther')}</Text>
          {row(Box, Button, other)}
        </Box>
        <Box flexDirection="column">
          {head(t(l, 'secPhone'))}
          {row(Box, Button, phone)}
          {pending !== '' && (
            <Box flexDirection="column">
              <Text>{t(l, 'serverPending', { v: pending, h: hostOf(pending), m: Math.max(1, Math.ceil(((pendingInfo?.at ?? now) + PENDING_TTL_MS - now) / 60_000)) })}</Text>
              {row(Box, Button, pendingItems)}
            </Box>
          )}
          {s.phone.channel === 'ntfy' && s.phone.server === '' ? (
            <Box flexDirection="column">
              <Text>{t(l, 'serverChoose')}</Text>
              {row(Box, Button, serverChoice)}
            </Box>
          ) : s.phone.channel === 'ntfy' ? (
            <Box flexDirection="column">
              <Text>{t(l, 'serverLine', { v: s.phone.server })}</Text>
              {row(Box, Button, serverChange)}
              <Text>{topic === '' ? t(l, 'topicNone') : t(l, 'topicLine', { v: ui.reveal ? topic : maskSecret(topic) })}</Text>
              {row(Box, Button, ntfy)}
              {ctx.manualTopic !== undefined && !sec.ntfyTopic && <Text>{t(l, 'topicManualHint')}</Text>}
              {topic !== '' && !ui.reveal && <Text dimColor>{t(l, 'subscribeHidden')}</Text>}
              {ui.reveal && urls !== null && (
                <Box flexDirection="column">
                  <Text>{t(l, 'subscribeHttp', { v: urls.http })}</Text>
                  <Text>{t(l, 'subscribeNtfy', { v: urls.ntfy })}</Text>
                  {qr !== null && (
                    <Box mono flexDirection="column">
                      {toHalfBlocks(qr, 2).map(line => (
                        <Text color="#000000" backgroundColor="#ffffff">{line}</Text>
                      ))}
                    </Box>
                  )}
                </Box>
              )}
            </Box>
          ) : (
            <Box flexDirection="column">
              <Text>{t(l, 'tgToken', { v: sec.telegramBotToken ? t(l, 'isSet', { v: maskSecret(sec.telegramBotToken) }) : t(l, 'isNotSet') })}</Text>
              <Text>{t(l, 'tgChat', { v: sec.telegramChatId ? t(l, 'isSet', { v: maskSecret(sec.telegramChatId) }) : t(l, 'isNotSet') })}</Text>
              <Text dimColor>{t(l, 'tgHow')}</Text>
            </Box>
          )}
        </Box>
        <Box flexDirection="column">
          <Text dimColor>{t(l, 'footSettings')}</Text>
          <Text dimColor>{t(l, 'usage')}</Text>
        </Box>
      </Box>
    )
    return e.surface === 'terminal' ? <Box flexDirection="column" overflowY="scroll">{body}</Box> : body
  }).catch(pass)
}
