import { expect, test } from 'claude-code/testing'
import { applyServer, buildPhonePayload, errorWhy, findSecretRow, setSecret, pendingServer, phoneConfigured, phoneWanted, sendPhone, stageServer } from './phone'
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

test('applyServer says false, and the server stays, when the setting cannot be saved', async () => {
  const store = new Map<string, unknown>()
  let failSave = false
  const $: any = {
    store: {
      get: async (k: string) => store.get(k),
      set: async (k: string, v: unknown) => {
        if (failSave && k === 'settings') throw new Error('disk full')
        store.set(k, v)
      },
    },
    clock: { now: async () => 1 },
    config: { list: async () => [{ key: 'p@m.ntfyTopic', value: '' }, { key: 'p@m.ntfyToken', value: '' }], set: async () => ({}) },
    plugin: { name: 'p' },
  }
  expect(await applyServer($, {}, 'https://ntfy.sh')).toBe(true)
  expect((store.get('settings') as any).phone.server).toBe('https://ntfy.sh')
  failSave = true
  await stageServer($, 'https://other.example')
  expect(await applyServer($, {}, 'https://other.example')).toBe(false)
  expect((store.get('settings') as any).phone.server).toBe('https://ntfy.sh')
  expect(await pendingServer($)).toBe('https://other.example')
})

const ROWS = [
  { key: 'theme', value: 'dark', provider: { plugin: 'engine', tier: 'core' } },
  { key: 'other@market.ntfyTopic', value: '', provider: { plugin: 'other', tier: 'user' } },
  { key: 'belltower@market.ntfyTopic', label: 'ntfy topic', value: '', provider: { plugin: 'belltower', tier: 'user' } },
  { key: 'belltower@market.ntfyToken', value: '', provider: { plugin: 'belltower', tier: 'user' } },
]

test('findSecretRow finds this plugin by bare name, <name>@x or provider, never another plugin or a look-alike', () => {
  expect(findSecretRow(ROWS, 'belltower', 'ntfyTopic')?.key).toBe('belltower@market.ntfyTopic')
  expect(findSecretRow([{ key: 'belltower.ntfyTopic' }], 'belltower', 'ntfyTopic')?.key).toBe('belltower.ntfyTopic')
  expect(findSecretRow([{ key: 'x.ntfyTopic', provider: { plugin: 'belltower@inline' } }], 'belltower', 'ntfyTopic')?.key).toBe('x.ntfyTopic')
  expect(findSecretRow(ROWS, 'bell', 'ntfyTopic')).toBeUndefined()
  expect(findSecretRow([{ key: 'belltower2@m.ntfyTopic' }], 'belltower', 'ntfyTopic')).toBeUndefined()
  expect(findSecretRow(ROWS, 'belltower', 'telegramChatId')).toBeUndefined()
  expect(findSecretRow([], 'belltower', 'ntfyTopic')).toBeUndefined()
})

test('setSecret writes to the listed key; a throw or a deny gives the real reason, never the value', async () => {
  const VALUE = 'cc-' + 'a'.repeat(32)
  const sent: any[] = []
  let mode: 'ok' | 'throw' | 'deny' | 'listfail' = 'ok'
  const $: any = {
    plugin: { name: 'belltower' },
    config: {
      list: async () => {
        if (mode === 'listfail') throw new Error('boom')
        return ROWS
      },
      set: async (a: any) => {
        sent.push(a)
        if (mode === 'throw') throw new Error(`unknown key ${a.key} value ${VALUE}`)
        if (mode === 'deny') return { deny: `only its dialog changes it (${VALUE})` }
        return { value: a.value }
      },
    },
  }
  expect(await setSecret($, 'ntfyTopic', VALUE)).toEqual({ ok: true })
  expect(sent[0]).toEqual({ key: 'belltower@market.ntfyTopic', value: VALUE })
  mode = 'throw'
  const a: any = await setSecret($, 'ntfyTopic', VALUE)
  expect(a.ok).toBe(false)
  expect(a.why).toContain('unknown key')
  expect(a.why).not.toContain(VALUE)
  expect(a.label).toBe('ntfy topic')
  mode = 'deny'
  const b: any = await setSecret($, 'ntfyTopic', VALUE)
  expect(b.why).toContain('only its dialog changes it')
  expect(b.why).not.toContain(VALUE)
  mode = 'listfail' // no rows: nothing is written, and it says why
  sent.length = 0
  const c: any = await setSecret($, 'ntfyTopic', VALUE)
  expect(c.ok).toBe(false)
  expect(c.why).toContain('no /config row')
  expect(sent).toHaveLength(0)
  // clearing with '' never mangles the message (split on an empty string)
  mode = 'throw'
  const d: any = await setSecret($, 'ntfyTopic', '')
  expect(d.why).toContain('unknown key')
})

test('errorWhy: an empty or odd thrown value still gives a readable reason', () => {
  expect(errorWhy(new Error(''))).toBe('unknown error')
  expect(errorWhy(undefined)).toBe('unknown error')
  expect(errorWhy('plain text')).toBe('plain text')
})
