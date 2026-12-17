import { expect, mock, test } from 'claude-code/testing'

const HOME = '/h'
const NOW = new Date(2026, 0, 15, 12, 0).getTime()
const stage = (w: World, server: string, at = NOW): void => void w.store.set('pending-server', { server, at })
// The CLI knows an installed plugin by <name>@<marketplace>; the manifest name alone is rejected.
const OWNER = 'belltower@belltower-marketplace'
// What the module sees as $.plugin.root in these tests: the folder above hooks/.
const PLUGIN_ROOT = String((import.meta as any).dir).replace(/\/hooks$/, '')
const PANE = {
  plugin: 'belltower',
  component: 'Pane',
  requestId: 'belltower-settings',
  props: { title: 'Notification settings', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

type Cli = 'ok' | 'nolist' | 'throw' | 'badjson' | 'noid' | 'failconf' | 'throwconf' | 'silentconf'
// cli: every `claude ...` call (argv, stdin); configures: the `plugin configure` ones.
type World = { clock: any; store: Map<string, any>; runs: string[][]; cli: { argv: string[]; stdin: string }[]; mode: Cli; app: boolean; installExit: number; installErr: string; failSettings: boolean; failRevoke: boolean }

function world(on: any, init: { app?: boolean; installExit?: number; installErr?: string; mode?: Cli } = {}): World {
  const w: World = { clock: undefined, store: new Map(), runs: [], cli: [], mode: init.mode ?? 'ok', app: init.app ?? true, installExit: init.installExit ?? 0, installErr: init.installErr ?? '', failSettings: false, failRevoke: false }
  w.clock = mock.clock(on, { now: NOW })
  on('env.get', (_: any, e: any) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('session.id', () => ({ value: 'sess1' }))
  on('store.get', (_: any, e: any) => ({ value: w.store.get(e.key) }))
  on('store.set', (_: any, e: any) => {
    if (w.failSettings && e.key === 'settings') throw new Error('disk full')
    if (w.failRevoke && e.key === 'topic-revoked') throw new Error('disk full')
    w.store.set(e.key, e.value)
    return { value: { isSet: true, version: 1 } }
  })
  on('fs.exists', () => ({ value: w.app }))
  on('fs.read', () => ({ deny: 'ENOENT' }))
  on('fs.write', () => ({ value: undefined }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'belltower' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: '' } }))
  on('process.run', (_h: any, e: any) => {
    if (e.argv[0] === 'claude') {
      const stdin = String(e.init?.stdin ?? '')
      w.cli.push({ argv: [...e.argv], stdin })
      const done = (exitCode: number, stdout = '', stderr = '') => ({ value: { exitCode, stdout, stderr, isStdoutTruncated: false } })
      if (e.argv[2] === 'list') {
        if (w.mode === 'throw') throw new Error('spawn claude ENOENT')
        if (w.mode === 'nolist') return done(1, '', 'unknown command')
        if (w.mode === 'badjson') return done(0, '[{"id":"belltower@x","installPath":')
        const other = { id: 'other@market', installPath: '/x/other', enabled: true, scope: 'user' }
        return done(0, JSON.stringify(w.mode === 'noid' ? [other] : [other, { id: OWNER, installPath: `${PLUGIN_ROOT}/`, enabled: true, scope: 'user' }]))
      }
      if (w.mode === 'throwconf') throw new Error(`cannot run ${stdin}`)
      if (w.mode === 'failconf') return done(1, '', `error: invalid value ${stdin}`)
      if (w.mode === 'silentconf') return done(0, 'something else', '')
      return done(0, 'Configuration saved. Restart Claude Code to apply it.')
    }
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

const dump = (w: World): string => JSON.stringify([...w.store.entries()])
const configures = (w: World) => w.cli.filter(c => c.argv[2] === 'configure')

test('connect phone: the topic is saved through the CLI on stdin only, QR and masking work', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  expect(saved(w).phone.server).toBe('https://ntfy.sh')
  await ui.press({ key: 'phone-connect' })
  // the plugin's own full id is resolved from `claude plugin list --json`, then configure runs with stdin
  expect(w.cli[0]!.argv).toEqual(['claude', 'plugin', 'list', '--json'])
  expect(configures(w)).toHaveLength(1)
  expect(configures(w)[0]!.argv).toEqual(['claude', 'plugin', 'configure', OWNER, '--values-stdin'])
  const sent = JSON.parse(configures(w)[0]!.stdin)
  expect(Object.keys(sent)).toEqual(['ntfyTopic'])
  expect(/^cc-[0-9a-f]{32}$/.test(sent.ntfyTopic)).toBe(true)
  const topic: string = sent.ntfyTopic
  // the secret is on stdin only: never in an argument, never in the store
  expect(JSON.stringify(w.cli.map(c => c.argv)).includes(topic)).toBe(false)
  expect(dump(w).includes(topic)).toBe(false)
  // the non-secret host it was made for is recorded, and the epoch moved
  expect(w.store.get('topic-host')).toBe('ntfy.sh')
  expect(typeof w.store.get('phone-epoch')).toBe('string')
  expect(saved(w).phone.enabled).toBe(true)
  expect(saved(w).phone.channel).toBe('ntfy')
  // freshly connected: revealed, QR drawn, both links shown, and the note says who uses it now
  let all = await texts(ui)
  expect(all).toContain('Saved. This session uses it now; other open sessions after restart.')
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

test('failconf with the revoked mark not writable: the pane warns that the old topic is not marked as ignored', async ($: any, on: any) => {
  const w = world(on, { mode: 'failconf' })
  w.failRevoke = true
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  await ui.press({ key: 'phone-connect' })
  const all = await texts(ui)
  expect(all).toContain('Could not store the topic in the plugin options')
  expect(all).toContain('the old topic could not be marked as ignored')
  expect(w.store.get('topic-revoked')).toBeUndefined()
  await ui.unmount()
})

// When the CLI cannot be used the topic stays in memory for this session (masked until Reveal) and the pane
// says which command and which field to use. Nothing is written to the store, the host binding is untouched.
for (const how of ['nolist', 'throw', 'badjson', 'noid', 'failconf', 'throwconf', 'silentconf'] as const) {
  test(`${how}: falls back to memory, names /plugin configure and the field, leaks nothing`, async ($: any, on: any) => {
    const w = world(on, { mode: how })
    await start($)
    const ui = await mount($)
    await ui.press({ key: 'server-public' })
    await ui.press({ key: 'phone-connect' })
    let all = await texts(ui)
    const idKnown = how === 'failconf' || how === 'throwconf' || how === 'silentconf'
    expect(all).toContain('Could not store the topic in the plugin options')
    if (idKnown) expect(all).toContain(`run /plugin configure ${OWNER}, paste it in "ntfy topic"`)
    else {
      // an unknown id is never replaced by the bare name (the CLI rejects it): the form and where to find the id are shown
      expect(all).toContain('run /plugin configure <name>@<marketplace> (the full id, name@marketplace, is shown by `claude plugin list`; from a shell, e.g.: printf \'{"ntfyTopic":"..."}\' | claude plugin configure <name>@<marketplace> --values-stdin, or use /plugin configure), paste it in "ntfy topic"')
      expect(all).toContain(how === 'noid' ? 'not in the installed list' : 'could not run claude (it must be on the PATH)')
    }
    expect(all).not.toMatch(/\/plugin configure belltower(?!@)/)
    expect(all).toContain('the topic saved before is ignored')
    expect(w.store.get('topic-revoked')).toBe('1') // the stored topic may be the one that leaked: no restart or other session uses it
    expect(all).toContain('This session uses it now')
    expect(all).not.toContain('Saved.')
    // masked until Reveal; the error text (which echoed the stdin) never shows the topic
    expect(all).toMatch(/Topic: •{12}[0-9a-f]{4}/)
    expect(all).toContain('Not saved yet')
    expect(/[▀▄█]/.test(all)).toBe(false)
    expect(all).not.toMatch(/cc-[0-9a-f]{32}/)
    expect(dump(w).includes('cc-')).toBe(false)
    expect(w.store.has('topic-host')).toBe(true) // bound at the first server choice (applyServer), not by this failed save
    expect(w.store.get('topic-host')).toBe('ntfy.sh')
    // this session still pushes with it
    expect(saved(w).phone.enabled).toBe(true)
    await ui.press({ key: 'phone-reveal' })
    all = await texts(ui)
    expect(/Topic: cc-[0-9a-f]{32}/.test(all)).toBe(true)
    expect(dump(w).includes('cc-')).toBe(false)
    expect(JSON.stringify(w.cli.map(c => c.argv)).includes('cc-')).toBe(false)
    await ui.unmount()
  })
}

test('a failed save after a host change leaves the stored binding alone (a restart will not reuse the old topic on the new host)', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  await ui.press({ key: 'phone-connect' })
  expect(w.store.get('topic-host')).toBe('ntfy.sh')
  stage(w, 'https://ntfy.example')
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'server-confirm' })
  w.mode = 'failconf'
  await ui.press({ key: 'phone-connect' })
  expect(w.store.get('topic-host')).toBe('ntfy.sh') // still the old host: after a restart the stored topic is ignored for ntfy.example
  expect(await texts(ui)).toContain('Could not store the topic in the plugin options')
  await ui.unmount()
})

test('no server by default: own-server button explains the command; the server can be changed back', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  expect(saved(w)?.phone?.server ?? '').toBe('')
  await ui.press({ key: 'server-own' })
  const note = await texts(ui)
  expect(note).toContain('/belltower phone server https://')
  expect(saved(w)?.phone?.server ?? '').toBe('')
  expect(w.cli).toHaveLength(0)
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
  expect(all).toContain(`Set both with /plugin configure ${OWNER} (Telegram bot token`)
  expect(all).not.toContain('/config')
  await ui.unmount()
})

test('telegram hint without a known id: the form name@marketplace and where to find the id, never the bare name', async ($: any, on: any) => {
  world(on, { mode: 'noid' })
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'phone-channel' })
  const all = await texts(ui)
  expect(all).toContain('Set both with /plugin configure <name>@<marketplace> (the full id, name@marketplace, is shown by `claude plugin list`')
  expect(all).toContain('claude plugin configure <name>@<marketplace> --values-stdin')
  expect(all).not.toMatch(/\/plugin configure belltower(?!@)/)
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

test('a staged server needs Confirm in the pane; a new host ties the saved secrets to the old host, the same host changes nothing', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  // the first server ever chosen ties what exists (an install-time topic or token) to itself
  expect(w.store.get('topic-host')).toBe('ntfy.sh')
  expect(w.store.get('token-host')).toBe('ntfy.sh')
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
  // nothing could be cleared (no CLI call at all): the bindings still say ntfy.sh, so they are ignored for the new host
  expect(w.cli).toHaveLength(0)
  expect(w.store.get('topic-host')).toBe('ntfy.sh')
  expect(w.store.get('token-host')).toBe('ntfy.sh')
  const e1 = w.store.get('phone-epoch')
  expect(typeof e1).toBe('string')
  // same host again: nothing moves
  stage(w, 'https://ntfy.example/')
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'server-confirm' })
  expect(w.store.get('phone-epoch')).toBe(e1)
  expect(w.cli).toHaveLength(0)
  await ui.unmount()
})

test('after a host change the saved topic is ignored (stale note, no QR) until Connect makes a new one; the token stays ignored', { options: { ntfyToken: 'tk_' + 'a'.repeat(10) } }, async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  await ui.press({ key: 'phone-connect' })
  const first = JSON.parse(configures(w)[0]!.stdin).ntfyTopic as string
  expect(await texts(ui)).not.toContain('is ignored')
  expect(await ui.find({ key: 'phone-retie' })).toBeUndefined()
  stage(w, 'https://ntfy.example')
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'server-confirm' })
  let all = await texts(ui)
  expect(all).toContain('Topic: not set')
  expect(all).toContain('The saved topic was made for another server and is ignored.')
  expect(all).toContain('The saved ntfy access token was made for another server and is ignored.')
  expect(all.includes(first)).toBe(false)
  expect(/[▀▄█]/.test(all)).toBe(false)
  expect(await ui.find({ key: 'phone-retie' })).toBeDefined()
  await ui.press({ key: 'phone-connect' })
  const second = JSON.parse(configures(w)[1]!.stdin).ntfyTopic as string
  expect(second).not.toBe(first)
  expect(w.store.get('topic-host')).toBe('ntfy.example')
  all = await texts(ui)
  expect(all).not.toContain('The saved topic was made for another server')
  expect(all).toContain(`https://ntfy.example/${second}`)
  // Connect rebinds only the topic: the token made for the old host is still ignored, and nothing re-ties it by itself
  expect(all).toContain('The saved ntfy access token was made for another server and is ignored.')
  expect(w.store.get('token-host')).toBe('ntfy.sh')
  // only the person's press re-ties it (a token made for the new protected server), and the epoch moves first;
  // the button names only what is ignored (the token), so a topic button never ties a token made elsewhere
  const epochBefore = w.store.get('phone-epoch')
  expect((await ui.find({ key: 'phone-retie' })).text ?? '').toContain('Use the saved token with ntfy.example')
  await ui.press({ key: 'phone-retie' })
  expect(w.store.get('token-host')).toBe('ntfy.example')
  expect(w.store.get('topic-host')).toBe('ntfy.example')
  expect(w.store.get('phone-epoch')).not.toBe(epochBefore)
  all = await texts(ui)
  expect(all).toContain('Done: the saved token will be used with ntfy.example.')
  expect(all).not.toContain('is ignored')
  expect(await ui.find({ key: 'phone-retie' })).toBeUndefined()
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

test('if the setting cannot be saved the server is NOT changed and an error is shown, and the epoch does not move', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  const epoch0 = w.store.get('phone-epoch')
  stage(w, 'https://ntfy.example')
  await ui.press({ key: 'refresh' })
  w.failSettings = true
  await ui.press({ key: 'server-confirm' })
  expect(saved(w).phone.server).toBe('https://ntfy.sh')
  expect(await texts(ui)).toContain('server was NOT changed')
  expect(w.store.get('phone-epoch')).toBe(epoch0)
  // same for the other way of changing host
  await ui.press({ key: 'server-change' })
  expect(saved(w).phone.server).toBe('https://ntfy.sh')
  expect(await texts(ui)).toContain('server was NOT changed')
  w.failSettings = false
  await ui.press({ key: 'server-change' })
  expect(saved(w).phone.server ?? '').toBe('')
  expect(w.store.get('phone-epoch')).not.toBe(epoch0)
  await ui.unmount()
})

test('first server choice ties an install-time topic to that host; `phone server none` keeps the tie, so another host never gets it', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  expect(w.cli).toHaveLength(0)
  expect(w.store.get('phone-epoch')).toBeUndefined()
  expect(w.store.get('topic-host')).toBe('ntfy.sh')
  const run = (args: string) => $.command.run({ command: 'belltower', args, origin: { kind: 'composer' }, presentation: 'text' })
  await run('phone server none')
  expect(saved(w).phone.server ?? '').toBe('')
  expect(w.store.get('topic-host')).toBe('ntfy.sh') // kept: "no server" must not make the next host look like the first one
  expect(w.store.get('phone-epoch')).toBeDefined()
  stage(w, 'https://other.example')
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'server-confirm' })
  expect(w.store.get('topic-host')).toBe('ntfy.sh') // other.example differs: the old secrets are ignored there
  await ui.unmount()
})

test('a topic made by another session reaches this one only after a restart: the pane drops its copy and says so', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  await ui.press({ key: 'phone-connect' })
  expect(await texts(ui)).toMatch(/Topic: (•{12}[0-9a-f]{4}|cc-)/)
  w.store.set('phone-epoch', 'other-session-new-topic')
  await ui.press({ key: 'refresh' })
  const all = await texts(ui)
  expect(all).toContain('Topic: not set')
  expect(all).toContain('Topic changed in another session; restart Claude Code to use it here.')
  expect(all).not.toContain('phone push is off')
  expect(/[▀▄█]/.test(all)).toBe(false)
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

test('two quick presses of Connect run one flow: the second is ignored with a note', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  await Promise.all([ui.press({ key: 'phone-connect' }), ui.press({ key: 'phone-connect' })])
  expect(configures(w)).toHaveLength(1)
  await ui.press({ key: 'phone-connect' }) // after it finished, a press works again
  expect(configures(w)).toHaveLength(2)
  await ui.unmount()
})

test('a failed save revokes the stored topic; a successful Connect lifts it again', async ($: any, on: any) => {
  const w = world(on, { mode: 'failconf' })
  await start($)
  const ui = await mount($)
  await ui.press({ key: 'server-public' })
  await ui.press({ key: 'phone-connect' })
  expect(w.store.get('topic-revoked')).toBe('1')
  expect(await texts(ui)).toContain('Not saved yet')
  w.mode = 'ok'
  await ui.press({ key: 'phone-connect' })
  expect(w.store.get('topic-revoked')).toBe('')
  expect(await texts(ui)).toContain('Saved.')
  await ui.unmount()
})

test('a revoked stored topic is ignored with its own note, and the button ties only the topic', { options: { ntfyTopic: 'cc-' + 'b'.repeat(32) } }, async ($: any, on: any) => {
  const w = world(on)
  w.store.set('settings', { phone: { enabled: true, channel: 'ntfy', server: 'https://ntfy.sh' } })
  w.store.set('topic-host', 'ntfy.sh')
  w.store.set('token-host', 'ntfy.example')
  w.store.set('topic-revoked', '1')
  await start($)
  const ui = await mount($)
  const all = await texts(ui)
  expect(all).toContain('Topic: not set')
  expect(all).toContain(`A new topic could not be stored, so the saved one is ignored. Paste the new topic with /plugin configure ${OWNER}`)
  expect(all).not.toContain('made for another server')
  expect((await ui.find({ key: 'phone-retie' })).text ?? '').toContain('Use the saved topic with ntfy.sh')
  await ui.press({ key: 'phone-retie' })
  expect(w.store.get('topic-revoked')).toBe('')
  expect(w.store.get('token-host')).toBe('ntfy.example') // untouched: only the topic was tied
  expect(await texts(ui)).not.toContain('Topic: not set') // the loaded topic is in use again
  await ui.unmount()
})
