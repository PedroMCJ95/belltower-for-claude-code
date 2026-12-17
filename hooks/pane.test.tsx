import { expect, mock, test } from 'claude-code/testing'

const HOME = '/h'
const NOW = new Date(2026, 0, 15, 12, 0).getTime()
const stage = (w: World, server: string, at = NOW): void => void w.store.set('pending-server', { server, at })
// As the loader keys an installed plugin: <name>@<marketplace>; the manifest name alone is `belltower`.
const OWNER = 'belltower@belltower-marketplace'
const FIELDS: [string, string][] = [['ntfyTopic', 'ntfy topic'], ['ntfyToken', 'ntfy access token'], ['telegramBotToken', 'Telegram bot token'], ['telegramChatId', 'Telegram chat id']]
const SECRET_TOPIC = 'cc-' + 'f'.repeat(32)
const PANE = {
  plugin: 'belltower',
  component: 'Pane',
  requestId: 'belltower-settings',
  props: { title: 'Notification settings', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

type World = { clock: any; store: Map<string, any>; runs: string[][]; sets: any[]; app: boolean; installExit: number; installErr: string; deny: string; owner: string | null; locked: boolean; fail: string }

function world(on: any, init: { app?: boolean; installExit?: number; installErr?: string; deny?: string; owner?: string | null; locked?: boolean } = {}): World {
  const w: World = { clock: undefined, store: new Map(), runs: [], sets: [], app: init.app ?? true, installExit: init.installExit ?? 0, installErr: init.installErr ?? '', deny: init.deny ?? '', owner: init.owner === undefined ? OWNER : init.owner, locked: init.locked ?? false, fail: '' }
  w.clock = mock.clock(on, { now: NOW })
  on('env.get', (_: any, e: any) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('session.id', () => ({ value: 'sess1' }))
  on('store.get', (_: any, e: any) => ({ value: w.store.get(e.key) }))
  on('store.set', (_: any, e: any) => {
    w.store.set(e.key, e.value)
    return { value: { isSet: true, version: 1 } }
  })
  on('fs.exists', () => ({ value: w.app }))
  on('fs.read', () => ({ deny: 'ENOENT' }))
  on('fs.write', () => ({ value: undefined }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'belltower' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('config.list', () => ({
    value: [
      { key: 'theme', label: 'Theme', kind: 'choice', value: 'dark', provider: { plugin: 'engine', tier: 'core' }, isLocked: false },
      ...(w.owner === null ? [] : FIELDS.map(([f, label]) => ({ key: `${w.owner}.${f}`, label, kind: 'text', value: '', provider: { plugin: 'belltower', tier: 'user' }, isLocked: w.locked }))),
    ],
  }))
  on('config.set', (_: any, e: any) => {
    w.sets.push(e)
    if (w.fail !== '') throw new Error(w.fail)
    return w.deny !== '' ? { deny: w.deny } : { value: e.value }
  })
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: '' } }))
  on('process.run', (_: any, e: any) => {
    if (e.argv[0] === '/bin/sh') return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false } }
    w.runs.push([...e.argv])
    const isInstall = e.argv[0] === '/bin/bash'
    const stdout = e.argv.includes('--check') ? 'authorized\n' : ''
    return { value: { exitCode: isInstall ? w.installExit : 0, stdout, stderr: isInstall ? w.installErr : '', isStdoutTruncated: false } }
  })
  return w
}

const start = async ($: any) => {
  await $.session.start({ cwd: '/work/demo-app', surface: 'terminal', isInteractive: true })
}
// What /belltower settings does before the pane draws: refresh the permission line.
const openViaCommand = ($: any) => $.command.run({ command: 'belltower', args: 'settings', origin: { kind: 'composer' }, presentation: 'text' })
const mount = ($: any, surface: 'terminal' | 'desktop' | 'mobile' | 'vscode' = 'desktop') => $.ui.mount({ ...PANE, surface })
const texts = async (ui: any): Promise<string> => (await ui.findAll({ type: 'Text' })).map((x: any) => x.text).join('\n')
const saved = (w: World): any => w.store.get('settings')

test('the pane draws status, controls and phone section on every surface', async ($: any, on: any) => {
  world(on)
  await start($)
  await openViaCommand($)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await mount($, surface)
    const all = await texts(ui)
    expect(all).toContain('Level: all')
    expect(all).toContain('Notification permission: authorized')
    expect(all).toContain('Phone push has no server yet')
    expect(await ui.find({ key: 'server-public' })).toBeDefined()
    expect(await ui.find({ key: 'server-own' })).toBeDefined()
    expect(await ui.find({ key: 'phone-connect' })).toBeUndefined()
    for (const key of ['level-all', 'ev-question', 'mute-30', 'quiet-toggle', 'quiet-preset', 'ttl-cycle', 'clear-on-return', 'replace-progress', 'lang', 'hide-project', 'test', 'clear', 'phone-enabled', 'phone-channel', 'phone-content', 'phone-test', 'server-public', 'refresh']) {
      expect(await ui.find({ key })).toBeDefined()
    }
    await ui.unmount()
  }
})

test('buttons change the stored settings', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'level-important' })
  expect(saved(w).level).toBe('important')
  await ui.press({ key: 'ev-progress' })
  expect(saved(w).events.progress).toBe(false)
  await ui.press({ key: 'ev-progress' })
  expect(saved(w).events.progress).toBe(true)
  await ui.press({ key: 'ttl-cycle' }) // 30 -> 60
  expect(saved(w).cleanup.ttlMinutes).toBe(60)
  await ui.press({ key: 'ttl-cycle' }) // 60 -> 240
  await ui.press({ key: 'ttl-cycle' }) // 240 -> 0
  expect(saved(w).cleanup.ttlMinutes).toBe(0)
  await ui.press({ key: 'clear-on-return' })
  expect(saved(w).cleanup.clearOnReturn).toBe(false)
  await ui.press({ key: 'replace-progress' })
  expect(saved(w).cleanup.replaceProgress).toBe(false)
  await ui.press({ key: 'hide-project' })
  expect(saved(w).privacy.hideProject).toBe(true)
  await ui.press({ key: 'quiet-toggle' })
  expect(saved(w).quietHours.enabled).toBe(true)
  await ui.press({ key: 'quiet-preset' })
  expect([saved(w).quietHours.start, saved(w).quietHours.end]).toEqual(['23:00', '07:00'])
  await ui.press({ key: 'quiet-preset' })
  expect([saved(w).quietHours.start, saved(w).quietHours.end]).toEqual(['00:00', '09:00'])
  await ui.press({ key: 'quiet-preset' })
  expect([saved(w).quietHours.start, saved(w).quietHours.end]).toEqual(['22:00', '08:00'])
  await ui.press({ key: 'mute-30' })
  expect(saved(w).muteUntil).toBe(new Date(2026, 0, 15, 12, 30).getTime())
  expect(await texts(ui)).toContain('Muted until 12:30')
  await ui.press({ key: 'mute-off' })
  expect(saved(w).muteUntil).toBe(0)
  await ui.press({ key: 'phone-content' })
  expect(saved(w).phone.content).toBe('summary')
  await ui.press({ key: 'phone-enabled' })
  expect(saved(w).phone.enabled).toBe(true)
  await ui.unmount()
})

test('language switch redraws the pane in Spanish', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'lang' })
  expect(saved(w).language).toBe('es')
  expect(await texts(ui)).toContain('Nivel: all')
  await ui.unmount()
})

test('connect phone: random topic goes to the secure config, QR and masking work', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  expect(saved(w).phone.server).toBe('https://ntfy.sh')
  await ui.press({ key: 'phone-connect' })
  const made = w.sets.filter((x: any) => x.value !== '')
  expect(made).toHaveLength(1)
  expect(made[0].key).toBe(`${OWNER}.ntfyTopic`)
  expect(/^cc-[0-9a-f]{32}$/.test(made[0].value)).toBe(true)
  const topic: string = made[0].value
  expect(saved(w).phone.enabled).toBe(true)
  expect(saved(w).phone.channel).toBe('ntfy')
  // the topic is never written to the store
  expect(JSON.stringify([...w.store.entries()]).includes(topic)).toBe(false)
  // freshly connected: revealed, QR drawn, both links shown
  let all = await texts(ui)
  expect(all).toContain(`https://ntfy.sh/${topic}`)
  expect(all).toContain(`ntfy://ntfy.sh/${topic}`)
  expect(/[▀▄█]/.test(all)).toBe(true)
  // hide: masked except the last 4, no QR, no full topic anywhere
  await ui.press({ key: 'phone-reveal' })
  all = await texts(ui)
  expect(all.includes(topic)).toBe(false)
  expect(all).toContain(`Topic: ${'•'.repeat(12)}${topic.slice(-4)}`)
  expect(/[▀▄█]/.test(all)).toBe(false)
  await ui.press({ key: 'phone-reveal' })
  expect(/[▀▄█]/.test(await texts(ui))).toBe(true)
  await ui.unmount()
})

test('a row locked by policy is reported without the topic and without the manual fallback', async ($: any, on: any) => {
  const w = world(on, { locked: true })
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  await ui.press({ key: 'phone-connect' })
  const all = await texts(ui)
  expect(all).toContain('Could not store the topic: locked by policy')
  expect(all).not.toContain('paste it in /config')
  expect(w.sets).toHaveLength(0)
  expect(saved(w)?.phone?.enabled ?? false).toBe(false)
  await ui.unmount()
})

// What the live test showed: the write threw and the pane said only "error". Now it says why, and since
// /config may be the only way to fill a sensitive row, the pane keeps the topic in memory (masked until
// Reveal) and names the row to paste it into.
for (const how of ['deny', 'throw', 'norow'] as const) {
  test(`${how}: the real reason is shown, the topic is kept masked and the /config row is named`, async ($: any, on: any) => {
    const w = world(on, how === 'norow' ? { owner: null } : {})
    if (how === 'deny') w.deny = 'only its dialog changes it'
    if (how === 'throw') w.fail = 'no implementation'
    await start($)
    const ui = await mount($)
    await ui.press({ key: 'server-public' })
    await ui.press({ key: 'phone-connect' })
    const all = await texts(ui)
    const why = how === 'deny' ? 'only its dialog changes it' : how === 'throw' ? 'no implementation' : 'no /config row for ntfyTopic'
    expect(all).toContain('Could not store the topic automatically')
    expect(all).toContain(why)
    expect(all).toContain('paste it in /config')
    expect(all).toContain(how === 'norow' ? 'row "ntfyTopic"' : 'row "ntfy topic"')
    expect(all).not.toContain('error')
    // masked until Reveal; the store never holds it; phone push stays off until it is really stored
    expect(all).toMatch(/Topic: •{12}[0-9a-f]{4}/)
    expect(/[▀▄█]/.test(all)).toBe(false)
    expect(JSON.stringify([...w.store.entries()]).includes('cc-')).toBe(false)
    expect(saved(w)?.phone?.enabled ?? false).toBe(false)
    await ui.press({ key: 'phone-reveal' })
    const shown = await texts(ui)
    expect(/Topic: cc-[0-9a-f]{32}/.test(shown)).toBe(true)
    expect(JSON.stringify([...w.store.entries()]).includes('cc-')).toBe(false)
    await ui.unmount()
  })
}

for (const owner of ['belltower', 'belltower@inline', 'belltower@some-market']) {
  test(`the key is resolved from config.list: owner ${owner}`, async ($: any, on: any) => {
    const w = world(on, { owner })
    await start($)
    const ui = await mount($)
    await ui.press({ key: 'server-public' })
    await ui.press({ key: 'phone-connect' })
    expect(w.sets.map((x: any) => x.key)).toEqual([`${owner}.ntfyTopic`])
    expect(await texts(ui)).toContain('Topic created')
    await ui.unmount()
  })
}

test('no server by default: own-server button explains the command; the server can be changed back', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  expect(saved(w)?.phone?.server ?? '').toBe('')
  await ui.press({ key: 'server-own' })
  const note = await texts(ui)
  expect(note).toContain('/belltower phone server https://')
  expect(saved(w)?.phone?.server ?? '').toBe('')
  expect(w.sets).toHaveLength(0)
  await ui.press({ key: 'server-public' })
  expect(await texts(ui)).toContain('ntfy server: https://ntfy.sh')
  await ui.press({ key: 'server-change' })
  expect(saved(w).phone.server).toBe('')
  expect(await ui.find({ key: 'phone-connect' })).toBeUndefined()
  await ui.unmount()
})

test('telegram channel shows masked status and how to set it', async ($: any, on: any) => {
  world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'phone-channel' })
  const all = await texts(ui)
  expect(all).toContain('Telegram bot token: not set')
  expect(all).toContain('Telegram chat id: not set')
  expect(all).toContain('/config')
  await ui.unmount()
})

test('install button runs install.sh without a shell string; failure is short and clean', async ($: any, on: any) => {
  const w = world(on, { app: false, installExit: 1, installErr: 'compile\nerror at /Users/someone/x.swift: boom' })
  await start($)
  const ui = await mount($)
  expect(await texts(ui)).toContain('Helper app: not installed')
  expect(await ui.find({ key: 'uninstall-app' })).toBeUndefined()
  await ui.press({ key: 'install-app' })
  const run = w.runs.find(r => r[0] === '/bin/bash')!
  expect(run).toHaveLength(2)
  expect(run[1]!.endsWith('/app/install.sh')).toBe(true)
  const note = await texts(ui)
  expect(note).toContain('Helper app install failed: error at ~/x.swift: boom')
  expect(note.includes('someone')).toBe(false)
  await ui.unmount()
})

test('/belltower install-app, uninstall-app and settings', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const run = async (args: string) => (await $.command.run({ command: 'belltower', args, origin: { kind: 'composer' }, presentation: 'text' })).text as string
  expect(await run('install-app')).toBe('Helper app installed.')
  expect(await run('uninstall-app')).toBe('Helper app removed.')
  const scripts = w.runs.filter(r => r[0] === '/bin/bash')
  expect(scripts[0]).toHaveLength(2)
  expect(scripts[1]![2]).toBe('--uninstall')
  expect(await run('settings')).toBe('Notification settings')
})

test('a staged server needs Confirm in the pane; a new host clears topic and token, the same host keeps them', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  w.sets.length = 0
  stage(w, 'https://ntfy.example')
  await ui.press({ key: 'refresh' })
  const all = await texts(ui)
  expect(all).toContain('https://ntfy.example')
  expect(all).toContain('Waiting for your confirmation')
  expect(all).toContain('expires in 10 min')
  expect(saved(w).phone.server).toBe('https://ntfy.sh')
  await ui.press({ key: 'server-cancel' })
  expect(w.store.get('pending-server')).toBe('')
  expect(saved(w).phone.server).toBe('https://ntfy.sh')
  stage(w, 'https://ntfy.example')
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'server-confirm' })
  expect(saved(w).phone.server).toBe('https://ntfy.example')
  expect(w.store.get('pending-server')).toBe('')
  expect(w.sets.map((x: any) => `${x.key}=${x.value}`).sort()).toEqual([`${OWNER}.ntfyToken=`, `${OWNER}.ntfyTopic=`])
  // same host again: nothing is cleared
  w.sets.length = 0
  stage(w, 'https://ntfy.example/')
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'server-confirm' })
  expect(w.sets).toHaveLength(0)
  await ui.unmount()
})

test('Confirm applies exactly the server the pane showed; a replaced or expired staged value is refused', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  // the pane shows A, then another actor stages B before the click
  stage(w, 'https://shown.example')
  await ui.press({ key: 'refresh' })
  expect(await texts(ui)).toContain('https://shown.example')
  stage(w, 'https://swapped.example')
  await ui.press({ key: 'server-confirm' })
  expect(saved(w).phone.server).toBe('https://ntfy.sh')
  expect(await texts(ui)).toContain('changed or expired')
  // the swapped value is now what the pane shows; confirming it works
  await ui.press({ key: 'server-confirm' })
  expect(saved(w).phone.server).toBe('https://swapped.example')
  // expiry: older than 10 minutes it is not shown and cannot be confirmed
  stage(w, 'https://slow.example', NOW)
  await ui.press({ key: 'refresh' })
  expect(await texts(ui)).toContain('https://slow.example')
  await w.clock.advance(10 * 60_000 + 1000)
  await ui.press({ key: 'server-confirm' })
  expect(saved(w).phone.server).toBe('https://swapped.example')
  expect(await texts(ui)).not.toContain('Waiting for your confirmation')
  await ui.unmount()
})

test('if the topic and token cannot be cleared the server is NOT changed and an error is shown', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  const epoch0 = w.store.get('phone-epoch')
  stage(w, 'https://ntfy.example')
  await ui.press({ key: 'refresh' })
  w.deny = 'locked by policy'
  await ui.press({ key: 'server-confirm' })
  expect(saved(w).phone.server).toBe('https://ntfy.sh')
  expect(await texts(ui)).toContain('server was NOT changed')
  expect(w.store.get('phone-epoch')).toBe(epoch0)
  // same for the other two ways of changing host
  await ui.press({ key: 'server-change' })
  expect(saved(w).phone.server).toBe('https://ntfy.sh')
  expect(await texts(ui)).toContain('server was NOT changed')
  w.deny = ''
  await ui.press({ key: 'server-change' })
  expect(saved(w).phone.server ?? '').toBe('')
  expect(w.store.get('phone-epoch')).not.toBe(epoch0)
  // the first server ever chosen has nothing to clear (nothing was ever sent), so a refusing config does not matter
  w.deny = 'locked by policy'
  await ui.press({ key: 'server-public' })
  expect(saved(w).phone.server).toBe('https://ntfy.sh')
  await ui.unmount()
})

test('first server choice keeps a topic entered at install time; later host changes and `phone server none` clear it', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  expect(w.sets).toHaveLength(0) // nothing cleared: there was no server before
  expect(w.store.get('phone-epoch')).toBeUndefined()
  // `phone server none` is the same as the pane button: drops the saved topic and token too
  const run = (args: string) => $.command.run({ command: 'belltower', args, origin: { kind: 'composer' }, presentation: 'text' })
  await run('phone server none')
  expect(w.sets.map((x: any) => `${x.key}=${x.value}`).sort()).toEqual([`${OWNER}.ntfyToken=`, `${OWNER}.ntfyTopic=`])
  expect(w.store.get('phone-epoch')).toBeDefined()
  expect(saved(w).phone.server ?? '').toBe('')
  await ui.unmount()
})

test('New topic moves the shared epoch so other sessions drop the old topic; the pane shows the host to confirm', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  expect(w.store.get('phone-epoch')).toBeUndefined()
  await ui.press({ key: 'phone-connect' })
  const e1 = w.store.get('phone-epoch')
  expect(typeof e1).toBe('string')
  await ui.press({ key: 'phone-connect' }) // "New topic"
  const e2 = w.store.get('phone-epoch')
  expect(typeof e2).toBe('string')
  expect(e2).not.toBe(e1)
  stage(w, 'https://ntfy.example:8443/base')
  await ui.press({ key: 'refresh' })
  expect(await texts(ui)).toContain('host: ntfy.example:8443')
  await ui.unmount()
})

test('Reveal hides itself after 30 seconds', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  await ui.press({ key: 'phone-connect' })
  expect(/[▀▄█]/.test(await texts(ui))).toBe(true)
  await w.clock.advance(29_000)
  await ui.press({ key: 'refresh' })
  expect(/[▀▄█]/.test(await texts(ui))).toBe(true)
  await w.clock.advance(2_000)
  await ui.press({ key: 'refresh' })
  const all = await texts(ui)
  expect(/[▀▄█]/.test(all)).toBe(false)
  expect(all).toContain('QR and full topic hidden')
  // pressing Reveal again shows it for another 30 seconds
  await ui.press({ key: 'phone-reveal' })
  expect(/[▀▄█]/.test(await texts(ui))).toBe(true)
  await w.clock.advance(31_000)
  await ui.press({ key: 'refresh' })
  expect(/[▀▄█]/.test(await texts(ui))).toBe(false)
  await ui.unmount()
})
