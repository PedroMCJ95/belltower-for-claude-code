import { expect, test } from 'claude-code/testing'
import { applyServer, buildPhonePayload, effectiveFor, errorWhy, lookupPluginId, ownPluginId, pendingServer, phoneConfigured, phoneWanted, retieSecrets, saveSecrets, sendPhone, stageServer } from './phone'
import { configureHint } from './i18n'
import { defaults } from './settings'

const S = () => ({ ...defaults(), phone: { ...defaults().phone, enabled: true, server: 'https://ntfy.sh' } })

test('type mode carries only the header: no project and no body', () => {
  const p = buildPhonePayload('done', 'en', S(), 'demo-app', 'Deployed the secret-project release')
  expect(p.text).toBe('Claude Code — Finished')
  expect(p.title).toBe('Claude Code')
  expect(JSON.stringify(p).includes('demo-app')).toBe(false)
  expect(JSON.stringify(p).includes('Deployed')).toBe(false)
  expect(buildPhonePayload('question', 'es', S(), 'demo-app', 'x').text).toBe('Claude Code — Te necesito')
  expect(buildPhonePayload('question', 'en', S(), 'p', 'x').priority).toBe('high')
  expect(buildPhonePayload('done', 'en', S(), 'p', 'x').priority).toBe('default')
})

test('summary mode carries title and cleaned body; hideProject drops the name', () => {
  const s = { ...S(), phone: { ...S().phone, content: 'summary' as const } }
  const p = buildPhonePayload('done', 'en', s, 'demo-app', 'All good')
  expect(p.title).toBe('demo-app · Claude Code')
  expect(p.text).toBe('Finished: All good')
  expect(buildPhonePayload('done', 'en', { ...s, privacy: { hideProject: true } }, 'demo-app', 'All good').title).toBe('Claude Code')
})

test('phone gating helpers', () => {
  expect(phoneWanted(S(), 'done')).toBe(true)
  expect(phoneWanted(S(), 'progress')).toBe(false)
  expect(phoneWanted(defaults(), 'done')).toBe(false)
  expect(phoneConfigured(S(), {})).toBe(false)
  expect(phoneConfigured(S(), { ntfyTopic: 'abc' })).toBe(true)
  expect(phoneConfigured({ phone: { ...S().phone, channel: 'telegram' } }, { telegramBotToken: 'x' })).toBe(false)
})

test('ntfy needs a server: none by default, so nothing is ever sent', async () => {
  const none = { phone: { ...defaults().phone, enabled: true } }
  expect(none.phone.server).toBe('')
  expect(phoneConfigured(none, { ntfyTopic: 'abc' })).toBe(false)
  const fetches: string[] = []
  const $ = { http: { fetch: async (u: string) => { fetches.push(u); return { ok: true } } } }
  const pay = buildPhonePayload('done', 'en', { ...none, privacy: { hideProject: false } }, 'x', '')
  expect(await sendPhone($, none, { ntfyTopic: 'abc' }, pay)).toEqual({ ok: false, reason: 'not_configured' })
  expect(fetches).toEqual([])
})

test('sendPhone validates formats before any request', async () => {
  const fetchCalls: any[] = []
  const $: any = { http: { fetch: async (u: string, i: any) => (fetchCalls.push([u, i]), { ok: true, status: 200 }) } }
  const pay = buildPhonePayload('done', 'en', S(), 'p', '')
  expect(await sendPhone($, S(), { ntfyTopic: '../evil' }, pay)).toEqual({ ok: false, reason: 'bad_config' })
  expect(await sendPhone($, S(), {}, pay)).toEqual({ ok: false, reason: 'not_configured' })
  expect(await sendPhone($, { phone: { ...S().phone, channel: 'telegram' } }, { telegramBotToken: 'x/y', telegramChatId: '1' }, pay)).toEqual({ ok: false, reason: 'bad_config' })
  expect(fetchCalls.length).toBe(0)
  const topic = 'topic-' + 'q'.repeat(12)
  expect(await sendPhone($, S(), { ntfyTopic: topic, ntfyToken: 'tk_' + 'a'.repeat(10) }, pay)).toEqual({ ok: true })
  const [url, init] = fetchCalls[0]
  expect(url).toBe(`https://ntfy.sh/${topic}`)
  expect(init.headers.Authorization).toBe('Bearer tk_aaaaaaaaaa')
  expect(init.headers.Title).toBe('Claude Code')
  expect(init.body).toBe('Claude Code — Finished')
  const tgTok = '123456789:' + 'Ab_'.repeat(10)
  const tgS = { phone: { ...S().phone, channel: 'telegram' as const } }
  expect(await sendPhone($, tgS, { telegramBotToken: tgTok, telegramChatId: '-1001' }, pay)).toEqual({ ok: true })
  expect(fetchCalls[1][0]).toBe(`https://api.telegram.org/bot${tgTok}/sendMessage`)
  expect(JSON.parse(fetchCalls[1][1].body)).toEqual({ chat_id: '-1001', text: 'Claude Code — Finished' })
  // errors: the result never contains url or token
  const bad: any = { http: { fetch: async () => { throw new Error(`boom ${topic}`) } } }
  const r = await sendPhone(bad, S(), { ntfyTopic: topic }, pay)
  expect(r).toEqual({ ok: false, reason: 'network' })
  expect(JSON.stringify(r).includes(topic)).toBe(false)
  const non200: any = { http: { fetch: async () => ({ ok: false, status: 500 }) } }
  expect(await sendPhone(non200, S(), { ntfyTopic: topic }, pay)).toEqual({ ok: false, reason: 'network' })
})

const fakeStore = () => {
  const store = new Map<string, unknown>()
  const fail = { settings: false, bind: false }
  const $: any = {
    store: {
      get: async (k: string) => store.get(k),
      set: async (k: string, v: unknown) => {
        if (fail.settings && k === 'settings') throw new Error('disk full')
        if (fail.bind && (k === 'topic-host' || k === 'token-host')) throw new Error('read only')
        store.set(k, v)
      },
    },
    clock: { now: async () => 1 },
    plugin: { name: 'belltower', root: '/c/belltower/belltower/1.0.0' },
  }
  return { store, fail, $ }
}

test('applyServer says false, and the server stays, when the setting or the binding cannot be saved', async () => {
  const { store, fail, $ } = fakeStore()
  expect(await applyServer($, {}, 'https://ntfy.sh')).toBe(true)
  expect((store.get('settings') as any).phone.server).toBe('https://ntfy.sh')
  expect(store.get('topic-host')).toBe('ntfy.sh')
  fail.settings = true
  await stageServer($, 'https://other.example')
  expect(await applyServer($, {}, 'https://other.example')).toBe(false)
  expect((store.get('settings') as any).phone.server).toBe('https://ntfy.sh')
  expect(await pendingServer($)).toBe('https://other.example')
  expect(store.get('phone-epoch')).toBeUndefined()
  // a binding that cannot be written also stops the very first choice of a server
  const f = fakeStore()
  f.fail.bind = true
  expect(await applyServer(f.$, {}, 'https://ntfy.sh')).toBe(false)
  expect(f.store.get('settings')).toBeUndefined()
})

test('ntfy.sh -> none -> another host: the secrets made for ntfy.sh are never usable for the other host', async () => {
  const { store, $ } = fakeStore()
  const ctx: any = { secrets: { ntfyTopic: 'topic-' + 'q'.repeat(12), ntfyToken: 'tk_' + 'a'.repeat(10) } }
  const eff = async () => effectiveFor($, ctx, (store.get('settings') as any) ?? defaults())
  expect(await applyServer($, ctx, 'https://ntfy.sh')).toBe(true)
  expect((await eff()).ntfyTopic).toBe(ctx.secrets.ntfyTopic)
  expect(await applyServer($, ctx, '')).toBe(true)
  expect(store.get('topic-host')).toBe('ntfy.sh') // "no server" keeps the tie
  expect(await applyServer($, ctx, 'https://other.example')).toBe(true)
  expect((await eff()).ntfyTopic).toBe('')
  expect((await eff()).ntfyToken).toBe('')
  // back on the host they were made for: usable again
  expect(await applyServer($, ctx, 'https://ntfy.sh')).toBe(true)
  expect((await eff()).ntfyTopic).toBe(ctx.secrets.ntfyTopic)
  expect((await eff()).ntfyToken).toBe(ctx.secrets.ntfyToken)
  // the session's own memory override (a topic it made but could not store) follows its own host
  ctx.topicHost = 'other.example'
  expect((await eff()).ntfyTopic).toBe('')
  ctx.topicHost = 'ntfy.sh'
  expect((await eff()).ntfyTopic).toBe(ctx.secrets.ntfyTopic)
  // telegram is not tied to a server
  ctx.secrets.telegramBotToken = '123456789:' + 'Ab_'.repeat(10)
  expect((await eff()).telegramBotToken).toBe(ctx.secrets.telegramBotToken)
})

// ---- saveSecrets --------------------------------------------------------------
const VALUE = 'cc-' + 'a'.repeat(32)
const ROOT = '/c/belltower/belltower/1.0.0'
type Fake = { calls: { argv: string[]; init: any }[]; list: string | (() => never); configure: (stdin: string) => any }
function fakeCli(over: Partial<Fake> = {}) {
  const f: Fake = {
    calls: [],
    list: JSON.stringify([
      { id: 'other@market', installPath: '/c/other/other/2.0.0', enabled: true, scope: 'user' },
      { id: 'belltower@belltower', installPath: ROOT, enabled: true, scope: 'user' },
    ]),
    configure: () => ({ exitCode: 0, stdout: 'Configuration saved. Restart Claude Code to apply it.\n', stderr: '' }),
    ...over,
  }
  const $: any = {
    plugin: { name: 'belltower', root: ROOT },
    process: {
      run: async (argv: string[], init: any) => {
        f.calls.push({ argv: [...argv], init })
        if (argv[2] === 'list') {
          if (typeof f.list === 'function') return f.list()
          return { exitCode: 0, stdout: f.list, stderr: '', isStdoutTruncated: false }
        }
        return f.configure(String(init?.stdin ?? ''))
      },
    },
  }
  return { f, $ }
}

test('ownPluginId matches the installPath (trailing slash, a root inside it) and refuses anything else', async () => {
  expect(await ownPluginId(fakeCli().$)).toBe('belltower@belltower')
  const slash = fakeCli({ list: JSON.stringify([{ id: 'belltower@belltower', installPath: ROOT + '/' }]) })
  expect(await ownPluginId(slash.$)).toBe('belltower@belltower')
  slash.$.plugin.root = ROOT + '/hooks'
  expect(await ownPluginId(slash.$)).toBe('belltower@belltower')
  slash.$.plugin.root = ROOT + '-old'
  expect(await ownPluginId(slash.$)).toBe(null)
  expect(await ownPluginId(fakeCli({ list: JSON.stringify([{ id: 'x@y', installPath: '/elsewhere' }]) }).$)).toBe(null) // a --plugin-dir load
  expect(await ownPluginId(fakeCli({ list: '[{"id":"belltower@b","installPath":' }).$)).toBe(null)
  expect(await ownPluginId(fakeCli({ list: JSON.stringify({ not: 'an array' }) }).$)).toBe(null)
  expect(await ownPluginId(fakeCli({ list: JSON.stringify([{ id: 'bell tower@b; rm', installPath: ROOT }]) }).$)).toBe(null) // never into argv
  const trunc = fakeCli({ list: () => ({ exitCode: 0, stdout: '[]', stderr: '', isStdoutTruncated: true }) as never })
  expect(await ownPluginId(trunc.$)).toBe(null)
  const spawn = fakeCli({ list: () => { throw new Error('spawn claude ENOENT') } })
  expect(await ownPluginId(spawn.$)).toBe(null)
})

test('saveSecrets: id from the list, configure with the JSON on stdin only, success on "saved" or "No configuration changes"', async () => {
  const { f, $ } = fakeCli()
  expect(await saveSecrets($, { ntfyTopic: VALUE })).toEqual({ ok: true, id: 'belltower@belltower' })
  expect(f.calls[0]!.argv).toEqual(['claude', 'plugin', 'list', '--json'])
  expect(f.calls[1]!.argv).toEqual(['claude', 'plugin', 'configure', 'belltower@belltower', '--values-stdin'])
  expect(JSON.parse(f.calls[1]!.init.stdin)).toEqual({ ntfyTopic: VALUE })
  expect(f.calls.every(c => c.init.timeoutMs === 20_000)).toBe(true)
  expect(JSON.stringify(f.calls.map(c => c.argv)).includes(VALUE)).toBe(false) // never in argv
  // empty values are never sent (the CLI would ignore them)
  f.calls.length = 0
  await saveSecrets($, { ntfyTopic: VALUE, ntfyToken: '' })
  expect(JSON.parse(f.calls[1]!.init.stdin)).toEqual({ ntfyTopic: VALUE })
  const same = fakeCli({ configure: () => ({ exitCode: 0, stdout: 'No configuration changes.', stderr: '' }) })
  expect((await saveSecrets(same.$, { ntfyTopic: VALUE })).ok).toBe(true)
})

test('saveSecrets failures fall back with a reason, the label and the id, and never contain the value', async () => {
  const cases: [string, Partial<Fake>][] = [
    ['exit 1 with the value echoed on stderr', { configure: s => ({ exitCode: 1, stdout: '', stderr: `error: bad value ${JSON.parse(s).ntfyTopic}\nsecond line`, }) }],
    ['a throw carrying the stdin', { configure: s => { throw new Error(`cannot run with ${s}`) } }],
    ['exit 0 but nothing says saved', { configure: () => ({ exitCode: 0, stdout: 'hello', stderr: '' }) }],
  ]
  for (const [name, over] of cases) {
    const { $ } = fakeCli(over)
    const r: any = await saveSecrets($, { ntfyTopic: VALUE })
    expect(r.ok).toBe(false)
    expect(r.id).toBe('belltower@belltower')
    expect(r.label).toBe('ntfy topic')
    expect(JSON.stringify(r).includes(VALUE)).toBe(false)
    expect(r.why.length > 0).toBe(true)
    expect(name.length > 0).toBe(true)
  }
  // no id (a --plugin-dir load): configure is never run, the fallback names the field, the id is null
  const none = fakeCli({ list: '[]' })
  const r: any = await saveSecrets(none.$, { ntfyTopic: VALUE, telegramChatId: '-1001' })
  expect(r).toMatchObject({ ok: false, id: null, label: 'ntfy topic, Telegram chat id' })
  expect(none.f.calls.every(c => c.argv[2] === 'list')).toBe(true)
  // a CLI that cannot start
  const dead = fakeCli({ list: () => { throw new Error('spawn claude ENOENT') } })
  expect(((await saveSecrets(dead.$, { ntfyTopic: VALUE })) as any).id).toBe(null)
  // nothing to save
  expect((await saveSecrets(fakeCli().$, { ntfyTopic: '' })).ok).toBe(false)
})

test('errorWhy: an empty or odd thrown value still gives a readable reason; every secret is removed', () => {
  expect(errorWhy(new Error(''))).toBe('unknown error')
  expect(errorWhy(undefined)).toBe('unknown error')
  expect(errorWhy('plain text')).toBe('plain text')
  expect(errorWhy(new Error('a first-secret-1 b second-secret-2 c'), 'first-secret-1', 'second-secret-2', '')).toBe('a b c')
})

test('ownPluginId: an exact installPath beats a containing folder; a containing folder counts only alone and with this plugin\'s own name', async () => {
  const list = (...x: object[]) => fakeCli({ list: JSON.stringify(x) })
  // another plugin whose folder contains this one is never chosen when an exact entry exists, whatever the order
  expect(await ownPluginId(list({ id: 'wrapper@m', installPath: '/c/belltower' }, { id: 'belltower@belltower', installPath: ROOT }).$)).toBe('belltower@belltower')
  // no exact entry: one containing folder with a foreign name is refused
  expect(await ownPluginId(list({ id: 'wrapper@m', installPath: '/c/belltower' }).$)).toBe(null)
  // one containing folder with this plugin's name is accepted
  expect(await ownPluginId(list({ id: 'belltower@m', installPath: '/c/belltower' }).$)).toBe('belltower@m')
  // two candidates: ambiguous, so none
  expect(await ownPluginId(list({ id: 'belltower@m', installPath: '/c/belltower' }, { id: 'belltower@n', installPath: '/c/belltower/belltower' }).$)).toBe(null)
  // two exact entries for one folder: the one with this plugin's name
  expect(await ownPluginId(list({ id: 'other@m', installPath: ROOT }, { id: 'belltower@m', installPath: ROOT }).$)).toBe('belltower@m')
  // an exact entry that carries another plugin's name is refused too, alone or with others
  expect(await ownPluginId(list({ id: 'other@m', installPath: ROOT }).$)).toBe(null)
  expect(await ownPluginId(list({ id: 'other@m', installPath: ROOT }, { id: 'third@m', installPath: ROOT }).$)).toBe(null)
})

test('lookupPluginId says why there is no id: the CLI could not be used, or the plugin is not listed', async () => {
  expect((await lookupPluginId(fakeCli().$)).why).toBe('ok')
  expect(await lookupPluginId(fakeCli({ list: '[]' }).$)).toEqual({ id: null, why: 'not-listed' })
  expect(await lookupPluginId(fakeCli({ list: () => { throw new Error('spawn claude ENOENT') } }).$)).toEqual({ id: null, why: 'cli' })
  expect(await lookupPluginId(fakeCli({ list: () => ({ exitCode: 127, stdout: '', stderr: 'not found', isStdoutTruncated: false }) as never }).$)).toEqual({ id: null, why: 'cli' })
  expect(await lookupPluginId(fakeCli({ list: 'not json' }).$)).toEqual({ id: null, why: 'cli' })
})

test('saveSecrets: when claude cannot be started the reason says so (it must be on the PATH); a missing entry says it is not listed', async () => {
  const dead: any = await saveSecrets(fakeCli({ list: () => { throw new Error('spawn claude ENOENT') } }).$, { ntfyTopic: VALUE })
  expect(dead.why).toContain('could not run claude')
  expect(dead.why).toContain('PATH')
  const none: any = await saveSecrets(fakeCli({ list: '[]' }).$, { ntfyTopic: VALUE })
  expect(none.why).toContain('not in the installed list')
  expect(none.why).not.toContain('PATH')
})

test('configureHint: the full id when known; otherwise the form, where to find it and the shell command (en and es), never the bare name', () => {
  expect(configureHint('en', 'belltower@belltower')).toBe('/plugin configure belltower@belltower')
  for (const l of ['en', 'es'] as const) {
    const h = configureHint(l, null)
    expect(h).toContain('/plugin configure <name>@<marketplace>')
    expect(h).toContain('claude plugin list')
    expect(h).toContain('claude plugin configure <name>@<marketplace> --values-stdin')
    expect(h).not.toMatch(/configure belltower(?!@)/)
  }
})

// ---- a stored topic that may have leaked (a failed save) ---------------------------
function memoryStore() {
  const m = new Map<string, unknown>()
  const $: any = {
    store: { get: async (k: string) => m.get(k), set: async (k: string, v: unknown) => void m.set(k, v) },
    clock: { now: async () => 1000 },
  }
  return { m, $ }
}

test('a revoked stored topic is ignored, except the unsaved one this session made; tying the topic lifts it, tying only the token does not', async () => {
  const { m, $ } = memoryStore()
  const s = S()
  m.set('topic-revoked', '1')
  expect((await effectiveFor($, { secrets: { ntfyTopic: 'old-topic', ntfyToken: 'tk_aaaa' } }, s)).ntfyTopic).toBe('')
  expect((await effectiveFor($, { secrets: { ntfyTopic: 'old-topic' }, unsaved: true }, s)).ntfyTopic).toBe('old-topic')
  const ctx: any = { secrets: { ntfyTopic: 'old-topic' } }
  expect(await retieSecrets($, ctx, 'https://ntfy.sh', { topic: false, token: true })).toBe(true)
  expect(m.get('topic-revoked')).toBe('1')
  expect(m.has('topic-host')).toBe(false)
  expect(m.get('token-host')).toBe('ntfy.sh')
  expect(await retieSecrets($, ctx, 'https://ntfy.sh', { topic: true, token: false })).toBe(true)
  expect(m.get('topic-revoked')).toBe('')
  expect(m.get('topic-host')).toBe('ntfy.sh')
  expect((await effectiveFor($, ctx, s)).ntfyTopic).toBe('old-topic')
})
