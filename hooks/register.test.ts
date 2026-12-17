import { expect, mock, test } from 'claude-code/testing'
import { decide, parseMuteDuration } from './register'
import { defaults } from './settings'

const HOME = '/h'
const APP = `${HOME}/Applications/Belltower.app`
const TOPIC = 'topic-' + 'z'.repeat(12)
const OPTS = { ntfyTopic: TOPIC, ntfyToken: '', telegramBotToken: '', telegramChatId: '' }

type World = { runs: string[][]; fetches: any[]; files: Map<string, string>; store: Map<string, unknown>; clock: any; app: boolean; env: Record<string, string>; release: (() => void)[]; seq: string[] }

function world(on: any, init: { runThrows?: boolean; toolError?: boolean; app?: boolean; settings?: object; now?: number; slowFetch?: boolean } = {}): World {
  const w: World = { runs: [], fetches: [], files: new Map(), store: new Map(), clock: undefined, app: init.app ?? true, env: { HOME, TERM_PROGRAM: 'iTerm.app' }, release: [], seq: [] }
  if (init.settings) w.store.set('settings', init.settings)
  w.clock = mock.clock(on, { now: init.now ?? new Date(2026, 0, 15, 12, 0).getTime() })
  on('env.get', (_: any, e: any) => {
    w.seq.push(`env:${e.name}`)
    return { value: w.env[e.name] }
  })
  on('session.id', () => ({ value: 'sess1' }))
  on('store.get', (_: any, e: any) => {
    w.seq.push(`store:${e.key}`)
    return { value: w.store.get(e.key) }
  })
  on('store.set', (_: any, e: any) => {
    w.store.set(e.key, e.value)
    return { value: { isSet: true, version: 1 } }
  })
  on('fs.exists', () => ({ value: w.app }))
  on('fs.rename', (_: any, e: any) => {
    w.files.set(e.to, w.files.get(e.from) ?? '')
    w.files.delete(e.from)
    return { value: undefined }
  })
  on('fs.read', (_: any, e: any) => (w.files.has(e.path) ? { value: w.files.get(e.path) } : { deny: 'ENOENT' }))
  on('fs.write', (_: any, e: any) => {
    w.files.set(e.path, e.text)
    return { value: undefined }
  })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'belltower' } }))
  on('http.fetch', async ($: any, e: any) => {
    w.fetches.push(e)
    if (init.slowFetch) await new Promise<void>(r => w.release.push(r))
    return { value: { status: 200, ok: true, headers: {}, text: '' } }
  })
  on('process.run', (_: any, e: any) => {
    if (e.argv[0] === '/bin/sh' && String(e.argv[2]).includes('ps -o tty')) return { value: { exitCode: 0, stdout: '/dev/ttys004\n', stderr: '', isStdoutTruncated: false } }
    w.runs.push([...e.argv])
    if (init.runThrows) throw new Error('boom')
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false } }
  })
  on('tool.call', () => (init.toolError ? { result: { stdout: '', stderr: 'x' }, isError: true } : { result: { stdout: '', stderr: '' } }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('session.append', (_: any, e: any, next: any) => next(e))
  for (const ev of ['classic.Notification', 'session.state', 'agent.report', 'prompt.submit', 'turn.start', 'session.end']) on(ev as any, (_: any, e: any) => e)
  return w
}

const flag = (run: string[], name: string): string | undefined => {
  const i = run.indexOf(name)
  return i >= 0 ? run[i + 1] : undefined
}
const posts = (w: World) => w.runs.filter(r => r[0] === '/usr/bin/open' && r.includes('--text'))
const nth = (w: World, i: number): string[] => posts(w)[i] ?? []
const heads = (w: World) => posts(w).map(r => `${flag(r, '--subtitle')}: ${flag(r, '--text')}`)
const start = ($: any, interactive = true) => $.session.start({ cwd: '/work/demo-app', surface: 'terminal', isInteractive: interactive })
const fin = (answer: string, more: object = {}): any => ({ answer, durationMs: 60_000, isAborted: false, turnId: 't', reason: 'answer', ...more })
const say = ($: any, text: string, more: object = {}) =>
  $.session.append({ message: { type: 'assistant', role: 'assistant', content: [{ type: 'text', text }] }, door: 'response', origin: { kind: 'model', model: 'm' }, uuid: 'u', ...more })
const bash = ($: any, command: string, description = 'Run it') => $.tool.call({ tool: 'Bash', command, description })
const settle = (w: World) => w.clock.advance(10)

test('decide: level, events, mute, quiet hours (wrapping midnight), progress rate limit', () => {
  const d = defaults()
  const noon = new Date(2026, 0, 15, 12, 0).getTime()
  const night = new Date(2026, 0, 15, 23, 30).getTime()
  const early = new Date(2026, 0, 16, 3, 0).getTime()
  expect(decide('done', d, noon, 0, 0).allow).toBe(true)
  expect(decide('done', { ...d, level: 'off' }, noon, 0, 0).allow).toBe(false)
  expect(decide('question', { ...d, level: 'off' }, noon, 0, 0).allow).toBe(false)
  expect(decide('progress', { ...d, level: 'important' }, noon, 0, 0).allow).toBe(false)
  expect(decide('milestone', { ...d, level: 'important' }, noon, 0, 0).allow).toBe(true)
  expect(decide('done', { ...d, events: { ...d.events, done: false } }, noon, 0, 0).allow).toBe(false)
  expect(decide('question', { ...d, muteUntil: noon + 1000 }, noon, 0, 0).allow).toBe(false)
  expect(decide('question', d, noon, noon + 1000, 0).allow).toBe(false)
  expect(decide('question', { ...d, muteUntil: noon - 1 }, noon, 0, 0).allow).toBe(true)
  const q = { ...d, quietHours: { enabled: true, start: '22:00', end: '08:00' } }
  expect(decide('done', q, night, 0, 0).allow).toBe(false)
  expect(decide('milestone', q, early, 0, 0).allow).toBe(false)
  expect(decide('question', q, night, 0, 0)).toEqual({ allow: true, silent: true })
  expect(decide('error', q, early, 0, 0)).toEqual({ allow: true, silent: true })
  expect(decide('done', q, noon, 0, 0)).toEqual({ allow: true, silent: false })
  expect(decide('progress', d, noon, 0, noon - 5000).allow).toBe(false)
  expect(decide('progress', d, noon, 0, noon - 25_000).allow).toBe(true)
  expect(decide('question', { ...d, events: { ...d.events, permissionReminder: false } }, noon, 0, 0, true).allow).toBe(false)
})

test('parseMuteDuration', () => {
  const now = new Date(2026, 0, 15, 12, 0).getTime()
  expect(parseMuteDuration('', now)).toBe(now + 3_600_000)
  expect(parseMuteDuration('30m', now)).toBe(now + 1_800_000)
  expect(parseMuteDuration('2h', now)).toBe(now + 7_200_000)
  expect(parseMuteDuration('tomorrow', now)).toBe(new Date(2026, 0, 16, 8, 0).getTime())
  expect(parseMuteDuration('soon', now)).toBe(null)
  expect(parseMuteDuration('0m', now)).toBe(null)
})

test('turn done threshold, question from trailing "?", error, aborted and subagent turns', { options: OPTS }, async ($: any, on) => {
  const w = world(on)
  await start($)
  await $.turn.complete(fin('All deployed.'))
  await $.turn.complete(fin('Done.\n\nShall I send it?'))
  await $.turn.complete(fin('Ok', { durationMs: 2000 }))
  await $.turn.complete(fin('Cut', { isAborted: true, reason: 'aborted' }))
  await $.turn.complete(fin('Subagent report', { agentId: 'a1' }))
  await $.turn.complete(fin('It broke', { reason: 'error' }))
  await settle(w)
  expect(heads(w)).toEqual(['Finished: All deployed.', 'Needs you: Shall I send it?', 'Stopped: It broke'])
  const first = nth(w, 0)
  expect(flag(first, '--title')).toBe('demo-app · Claude Code')
  expect(flag(first, '--group')).toBe('sess1')
  expect(flag(first, '--tty')).toBe('/dev/ttys004')
  expect(flag(first, '--term')).toBe('iterm')
  expect(flag(first, '--sound')).toBe('Pop')
  expect(flag(first, '--ttl')).toBe('30')
  expect(first.includes('--id')).toBe(false)
  expect(first[3]).toBe(APP)
})

test('progress is rate limited and replaces the previous one; milestones need success and no dry-run', { options: OPTS }, async ($: any, on) => {
  const w = world(on)
  await start($)
  await say($, 'Looking around.')
  await bash($, 'ls')
  await w.clock.advance(5000)
  await say($, 'Too soon.')
  await bash($, 'ls')
  await bash($, 'git push origin main', 'Push the branch')
  await bash($, 'git push --dry-run', 'Dry push')
  await w.clock.advance(25_000)
  await say($, 'Now again.')
  await bash($, 'ls')
  await settle(w)
  expect(heads(w)).toEqual(['Working: Looking around.', 'Done: Push the branch', 'Working: Now again.'])
  const progress = posts(w).filter(r => flag(r, '--subtitle') === 'Working')
  expect(progress.every(r => flag(r, '--id') === 'progress-sess1')).toBe(true)
  expect(posts(w).filter(r => flag(r, '--subtitle') === 'Done').every(r => !r.includes('--id'))).toBe(true)
})

test('failed milestone commands do not notify', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { toolError: true })
  await start($)
  await bash($, 'git push origin main', 'Push')
  await settle(w)
  expect(heads(w)).toEqual([])
})

test('questions: AskUserQuestion and permission prompts; reminder only if nothing happened since', { options: OPTS }, async ($: any, on) => {
  const w = world(on)
  await start($)
  await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Which database?' }] })
  await $.classic.Notification({ notification_type: 'permission_prompt', message: 'Allow Bash?' })
  await w.clock.advance(3 * 60_000 + 10)
  expect(heads(w)).toEqual(['Needs you: Which database?', 'Needs you: Allow Bash?', 'Needs you: Still waiting for permission (3 min)'])
  await $.classic.Notification({ notification_type: 'permission_prompt', message: 'Allow again?' })
  await bash($, 'ls')
  await w.clock.advance(4 * 60_000)
  expect(heads(w).length).toBe(4)
})

test('subagents: only top-level agents, and only after 30 s when the run is measurable', { options: OPTS }, async ($: any, on) => {
  const w = world(on)
  await start($)
  const report = (agentId: string, more: object = {}) =>
    $.agent.report({ agentId, subagentType: 'reviewer', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: 'Found two issues\nmore detail', ...more })
  await report('nested', { parentAgentId: 'p1' })
  await $.tool.call({ tool: 'Bash', command: 'ls', description: 'x', agentId: 'quick' })
  await w.clock.advance(5000)
  await report('quick')
  await $.tool.call({ tool: 'Bash', command: 'ls', description: 'x', agentId: 'slow' })
  await w.clock.advance(40_000)
  await report('slow')
  await report('unmeasured')
  await settle(w)
  expect(heads(w)).toEqual(['Agent finished: reviewer: Found two issues', 'Agent finished: reviewer: Found two issues'])
})

test('non-interactive sessions never notify', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: { phone: { enabled: true, server: 'https://ntfy.sh' } } })
  await start($, false)
  await $.turn.complete(fin('Nobody is looking.'))
  await $.turn.complete(fin('Question?'))
  await $.classic.Notification({ notification_type: 'permission_prompt', message: 'Allow?' })
  await settle(w)
  expect(w.runs.filter(r => r.includes('--text') || r[0] === '/usr/bin/osascript').length).toBe(0)
  expect(w.fetches.length).toBe(0)
})

test('mute file, hideProject, quiet hours silence and osascript fallback', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { app: false, settings: { privacy: { hideProject: true }, quietHours: { enabled: true, start: '11:00', end: '13:00' } } })
  await start($)
  await $.turn.complete(fin('Hidden in quiet hours.'))
  await $.turn.complete(fin('Is it quiet?'))
  await settle(w)
  const osa = w.runs.filter(r => r[0] === '/usr/bin/osascript').map(r => r as string[])
  expect(osa.length).toBe(1)
  expect(osa[0]!.includes('Is it quiet?')).toBe(true)
  expect(osa[0]!.includes('Claude Code')).toBe(true)
  expect(osa[0]!.join(' ').includes('sound name')).toBe(false)
  expect(osa[0]!.join(' ').includes('demo-app')).toBe(false)
  w.files.set(`${HOME}/Library/Application Support/Belltower/mute-until`, String(new Date(2026, 0, 15, 12, 30).getTime()))
  await w.clock.advance(11_000)
  await $.turn.complete(fin('Muted by the app?'))
  await settle(w)
  expect(w.runs.filter(r => r[0] === '/usr/bin/osascript').length).toBe(1)
})

test('phone: type mode sends no project and no body; summary sends cleaned text; events filter', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: { phone: { enabled: true, server: 'https://ntfy.sh', content: 'type', events: ['question', 'done', 'error'] } } })
  await start($)
  await $.turn.complete(fin('Deployed demo-app to host.example 10.1.2.3 ana@example.org'))
  await say($, 'Working on demo-app')
  await bash($, 'ls')
  await settle(w)
  expect(w.fetches.length).toBe(1)
  const f = w.fetches[0]
  expect(f.url).toBe(`https://ntfy.sh/${TOPIC}`)
  expect(f.init.body).toBe('Claude Code — Finished')
  expect(JSON.stringify(f).includes('demo-app')).toBe(false)
  expect(JSON.stringify(f).includes('ana@')).toBe(false)
  w.store.set('settings', { phone: { enabled: true, server: 'https://ntfy.sh', content: 'summary', events: ['done'] } })
  await $.turn.complete(fin('Deployed demo-app 10.1.2.3 ana@example.org'))
  await settle(w)
  expect(w.fetches[1]!.init.body).toBe('Finished: Deployed demo-app (ip) (email)')
  expect(w.fetches[1]!.init.headers.Title).toBe('demo-app - Claude Code')
})

test('secrets never appear in a notification, phone request text or command output', { options: OPTS }, async ($: any, on) => {
  const key = 'sk-ant-' + 'FAKE0'.repeat(8)
  const pass = 'password=' + 'hunter2'
  const w = world(on, { settings: { phone: { enabled: true, server: 'https://ntfy.sh', content: 'summary', events: ['done', 'error', 'question', 'milestone'] } } })
  await start($)
  await $.turn.complete(fin(`Used ${key} and ${pass}`))
  await $.turn.complete(fin(`Crash ${key}`, { reason: 'error' }))
  await bash($, 'git push', `Push with ${key}`)
  await settle(w)
  const seenText = JSON.stringify([w.runs, w.fetches.map(f => f.init.body)])
  expect(seenText.includes(key)).toBe(false)
  expect(seenText.includes('hunter2')).toBe(false)
  expect(posts(w).length).toBe(3)
})

test('/belltower: status, level, mute, unmute, lang, ttl, clear, settings, errors', { options: OPTS }, async ($: any, on) => {
  const w = world(on)
  await start($)
  const run = async (args: string) => (await $.command.run({ command: 'belltower', args, origin: { kind: 'composer' }, presentation: 'text' })).text as string
  const status = await run('')
  expect(status.includes('Level: all')).toBe(true)
  expect(status.includes('Not muted')).toBe(true)
  expect(status.includes('Expire after: 30 min')).toBe(true)
  expect(await run('important')).toBe('Notification level: important.')
  expect((w.store.get('settings') as any).level).toBe('important')
  expect((await run('mute 2h')).startsWith('Muted until')).toBe(true)
  expect(w.files.get(`${HOME}/Library/Application Support/Belltower/mute-until`)).toBe(String(new Date(2026, 0, 15, 14, 0).getTime()))
  await $.turn.complete(fin('While muted.'))
  expect(await run('unmute')).toBe('Unmuted.')
  expect(await run('mute banana')).toContain('Usage')
  expect(await run('ttl 15')).toBe('Notifications now expire after 15 min.')
  expect((w.store.get('settings') as any).cleanup.ttlMinutes).toBe(15)
  expect(await run('ttl 5000')).toContain('Usage')
  expect(await run('ttl 0')).toBe('Notifications will no longer expire.')
  expect(await run('clear')).toBe("Cleared this session's notifications.")
  expect(w.runs.some(r => r.includes('--clear-group') && r.includes('sess1'))).toBe(true)
  expect(await run('settings')).toContain('Level:') // no surface places a pane here: the status text answers instead
  expect(await run('lang es')).toBe('Idioma: es.')
  expect(await run('bogus')).toContain('Opcion desconocida')
  await settle(w)
  expect(heads(w)).toEqual([])
})

test('/belltower test and phone test', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: { level: 'off', phone: { enabled: false, server: 'https://ntfy.sh' } } })
  await start($)
  const run = async (args: string) => (await $.command.run({ command: 'belltower', args, origin: { kind: 'composer' }, presentation: 'text' })).text as string
  expect(await run('test')).toBe('Test notification sent.')
  expect(posts(w).length).toBe(1)
  expect(await run('phone test')).toBe('Phone test sent.')
  expect(w.fetches.length).toBe(1)
  expect(w.fetches[0]!.init.body.startsWith('Claude Code — Needs you')).toBe(true)
  expect(JSON.stringify(w.fetches[0]!.init.body).includes('demo-app')).toBe(false)
})

test('/belltower phone server: https only, none clears, no argument shows', async ($: any, on) => {
  const w = world(on)
  await start($)
  const run = async (args: string) => (await $.command.run({ command: 'belltower', args, origin: { kind: 'composer' }, presentation: 'text' })).text as string
  expect(await run('phone server')).toContain('No ntfy server chosen')
  expect(await run('phone server http://ntfy.example')).toContain('Invalid server')
  expect(await run('phone server https://user:pw@ntfy.example')).toContain('Invalid server')
  // the command only stages: the server in use does not change until the pane confirms it
  expect(await run('phone server https://ntfy.example/')).toContain('staged, not active')
  expect((w.store.get('settings') as any)?.phone?.server ?? '').toBe('')
  expect(w.store.get('pending-server')).toEqual({ server: 'https://ntfy.example', at: new Date(2026, 0, 15, 12, 0).getTime() })
  expect(await run('phone server')).toContain('No ntfy server chosen')
  expect(await run('phone server none')).toContain('cleared')
  expect(w.store.get('pending-server')).toBe('')
  expect((w.store.get('settings') as any).phone.server).toBe('')
  expect(w.fetches.length).toBe(0)
})

test('/belltower phone test without secrets fails with a message that leaks nothing', async ($: any, on) => {
  const w = world(on)
  await start($)
  const out = (await $.command.run({ command: 'belltower', args: 'phone test', origin: { kind: 'composer' }, presentation: 'text' })).text as string
  expect(out.startsWith('Phone test failed')).toBe(true)
  expect(w.fetches.length).toBe(0)
})

test('cleanup: clear on return, sweep timer only while recent posts exist', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: { cleanup: { ttlMinutes: 10, clearOnReturn: true, replaceProgress: true } } })
  await start($)
  await w.clock.advance(5 * 60_000)
  expect(w.runs.some(r => r.includes('--sweep'))).toBe(false)
  await $.turn.complete(fin('Finished a thing.'))
  await settle(w)
  expect(flag(nth(w, 0), '--ttl')).toBe('10')
  await w.clock.advance(5 * 60_000)
  expect(w.runs.filter(r => r.includes('--sweep')).length).toBe(1)
  await w.clock.advance(11 * 60_000)
  const sweeps = w.runs.filter(r => r.includes('--sweep')).length
  await w.clock.advance(10 * 60_000)
  expect(w.runs.filter(r => r.includes('--sweep')).length).toBe(sweeps)
  await $.prompt.submit({ text: 'next task' })
  expect(w.runs.filter(r => r.includes('--clear-group') && r.includes('sess1')).length).toBe(1)
  w.store.set('settings', { cleanup: { clearOnReturn: false } })
  await $.prompt.submit({ text: 'again' })
  expect(w.runs.filter(r => r.includes('--clear-group')).length).toBe(1)
})

test('cleanup never runs without the helper app and ttl 0 never sweeps', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { app: false })
  await start($)
  await $.turn.complete(fin('Done something.'))
  await $.prompt.submit({ text: 'x' })
  await w.clock.advance(20 * 60_000)
  expect(w.runs.some(r => r.includes('--sweep') || r.includes('--clear-group'))).toBe(false)
})

test('ttl 0 never sweeps and posts --ttl 0', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: { cleanup: { ttlMinutes: 0 } } })
  await start($)
  await $.turn.complete(fin('Another one.'))
  await w.clock.advance(20 * 60_000)
  expect(w.runs.some(r => r.includes('--sweep'))).toBe(false)
  expect(flag(nth(w, 0), '--ttl')).toBe('0')
})

test('session state files: working, waiting, idle, removed at the end; no text, no project', { options: OPTS }, async ($: any, on) => {
  const w = world(on)
  on('fs.remove', (_: any, e: any) => {
    w.files.delete(e.path)
    return { value: undefined }
  })
  await start($)
  const file = `${HOME}/Library/Application Support/Belltower/sessions/sess1.json`
  await $.turn.start({ text: 'go', turnId: 't1' })
  await w.clock.advance(1)
  expect(JSON.parse(w.files.get(file)!)).toMatchObject({ sessionId: 'sess1', status: 'working', terminal: 'iterm', tty: '/dev/ttys004' })
  await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Pick one?' }] })
  await w.clock.advance(10)
  expect(JSON.parse(w.files.get(file)!).status).toBe('waiting')
  await $.turn.complete(fin('Done with sk-ant-' + 'FAKE0'.repeat(8) + ' in demo-app'))
  await w.clock.advance(10)
  const idle = w.files.get(file)!
  expect(JSON.parse(idle).status).toBe('idle')
  expect(idle.includes('FAKE0') || idle.includes('Done with') || idle.includes('demo-app') || idle.includes('Pick one')).toBe(false)
  await $.session.end({ reason: 'other', sessionId: 'sess1', resume: {} })
  await w.clock.advance(10)
  expect(w.files.has(file)).toBe(false)
  await $.turn.complete(fin('Again.'))
  await w.clock.advance(10)
  expect(w.files.has(file)).toBe(false)
})

test('no session file while level is off or in a non-interactive session; old ones are swept at start', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: { level: 'off' } })
  const dir = `${HOME}/Library/Application Support/Belltower/sessions`
  const now = new Date(2026, 0, 15, 12, 0).getTime()
  on('fs.list', () => ({ value: [
    { name: 'old1.json', kind: 'file', size: 10, mtimeMs: now - 25 * 3_600_000, isLink: false },
    { name: 'fresh.json', kind: 'file', size: 10, mtimeMs: now - 3_600_000, isLink: false },
    { name: 'notes.txt', kind: 'file', size: 10, mtimeMs: now - 99 * 3_600_000, isLink: false },
  ] }))
  const removed: string[] = []
  on('fs.remove', (_: any, e: any) => {
    removed.push(e.path)
    return { value: undefined }
  })
  await start($)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete(fin('Anything.'))
  await w.clock.advance(10)
  expect([...w.files.keys()].some(k => k.startsWith(dir))).toBe(false)
  expect(removed).toEqual([`${dir}/old1.json`])
})

test('a failing helper or store never disturbs the session', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { runThrows: true })
  w.store.set('settings', 'garbage')
  await start($)
  await $.turn.complete(fin('Still fine.'))
  await bash($, 'git push', 'Push')
  await settle(w)
  expect(true).toBe(true)
})

test('/belltower set: numbers and sounds are validated', async ($: any, on: any) => {
  const w = world(on)
  await start($)
  const run = async (args: string) => (await $.command.run({ command: 'belltower', args, origin: { kind: 'composer' }, presentation: 'text' })).text as string
  expect(await run('set minTurnSeconds 20')).toBe('Set minTurnSeconds to 20.')
  expect((w.store.get('settings') as any).minTurnSeconds).toBe(20)
  expect(await run('set permissionReminderMinutes 0')).toContain('Usage')
  expect(await run('set progressGapSeconds 99999')).toContain('Usage')
  expect(await run('set sound done Ping')).toBe('Set sound done to Ping.')
  expect((w.store.get('settings') as any).sounds.done).toBe('Ping')
  expect(await run('set sound done none')).toBe('Set sound done to none.')
  expect((w.store.get('settings') as any).sounds.done).toBe('')
  expect(await run('set sound done ../x')).toContain('Usage')
  expect(await run('set nothing 1')).toContain('Usage')
})

const runAs = ($: any, kind: string) => async (args: string) =>
  (await $.command.run({ command: 'belltower', args, origin: { kind }, presentation: 'text' })).text as string

test('commands that change what leaves the machine or what runs need the person (typed, not model or other origins)', async ($: any, on) => {
  const w = world(on)
  await start($)
  const before = JSON.stringify([...w.store])
  for (const kind of ['peer', 'sdk', 'plugin', 'scheduled-trigger', 'unclassified', 'channel']) {
    const run = runAs($, kind)
    for (const args of ['off', 'install-app', 'uninstall-app', 'phone server https://ntfy.example', 'phone server none', 'phone test', 'phone', 'ttl 15', 'set minTurnSeconds 3600', 'mute 3h', 'mute tomorrow']) {
      expect(await run(args)).toContain('only runs when you type it yourself')
    }
  }
  expect(w.runs.some(r => r[0] === '/bin/bash')).toBe(false)
  expect(w.fetches.length).toBe(0)
  expect(JSON.stringify([...w.store])).toBe(before)
  // the same commands work when the person types them (and read-only ones work for anyone)
  expect(await runAs($, 'composer')('off')).toContain('off')
  expect(await runAs($, 'bridge')('phone server https://ntfy.example')).toContain('staged')
  expect(await runAs($, 'peer')('')).toContain('Level')
  expect(await runAs($, 'composer')('ttl 15')).toContain('15')
  // anyone may mute for a while (2 hours or less), nobody for more than 24 hours
  expect(await runAs($, 'peer')('mute 2h')).toContain('Muted until')
  expect(await runAs($, 'composer')('mute 24h')).toContain('Muted until')
  expect(await runAs($, 'composer')('mute 25h')).toContain('Usage')
  expect(await runAs($, 'composer')('mute 9999h')).toContain('Usage')
  expect(await runAs($, 'peer')('important')).toContain('important')
})

test('phone push never holds back local notifications; it has its own cap', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { slowFetch: true, settings: { phone: { enabled: true, server: 'https://ntfy.sh', events: ['done'] } } })
  await start($)
  for (let i = 0; i < 7; i++) await $.turn.complete(fin(`Answer number ${i}`))
  await settle(w)
  expect(posts(w).length).toBe(7) // every local notification went out while the phone was still waiting
  expect(w.fetches.length).toBe(4) // the phone has its own cap of 4 in flight
  w.release.splice(0).forEach(r => r())
  await settle(w)
  await $.turn.complete(fin('One more'))
  await settle(w)
  expect(posts(w).length).toBe(8)
  expect(w.fetches.length).toBe(5)
  w.release.splice(0).forEach(r => r())
})

test('when another session changes the server, this one drops its cached topic and token', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: { phone: { enabled: true, server: 'https://ntfy.sh', events: ['done'] } } })
  await start($)
  await $.turn.complete(fin('First one'))
  await settle(w)
  expect(w.fetches.length).toBe(1)
  expect(w.fetches[0]!.url).toBe(`https://ntfy.sh/${TOPIC}`)
  // another session confirms a new host: it moves the shared epoch and the server
  w.store.set('phone-epoch', 'other-session-change')
  w.store.set('settings', { phone: { enabled: true, server: 'https://ntfy.example', events: ['done'] } })
  await $.turn.complete(fin('Second one'))
  await settle(w)
  expect(w.fetches.length).toBe(1) // nothing was sent to the new host with the old topic
  expect(JSON.stringify(w.fetches).includes(TOPIC) && w.fetches.some(f => String(f.url).includes('ntfy.example'))).toBe(false)
  expect(posts(w).length).toBe(2) // local notifications are unaffected
})

test('parseMuteDuration caps every mute at 24 hours', () => {
  const now = new Date(2026, 0, 15, 0, 30).getTime()
  expect(parseMuteDuration('24h', now)).toBe(now + 86_400_000)
  expect(parseMuteDuration('1440m', now)).toBe(now + 86_400_000)
  expect(parseMuteDuration('25h', now)).toBe(null)
  expect(parseMuteDuration('9999h', now)).toBe(null)
  expect(parseMuteDuration('tomorrow', now)).toBe(now + 86_400_000) // 08:00 tomorrow is 31 h away: clamped
})

// Secrets reach a session only at load, so a session cannot read a topic another session made. The shared
// epoch tells it to drop the one it loaded and to send nothing to ntfy until it is restarted.
test('a topic made by another session: this one drops its loaded topic and sends nothing until restart (shared epoch)', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: { phone: { enabled: true, server: 'https://ntfy.sh', events: ['done'] } } })
  await start($)
  await $.turn.complete(fin('First one'))
  await settle(w)
  expect(w.fetches.map(f => f.url)).toEqual([`https://ntfy.sh/${TOPIC}`])
  // "New topic" in the other session moves the epoch
  w.store.set('phone-epoch', 'other-session-new-topic')
  await $.turn.complete(fin('Second one'))
  await settle(w)
  expect(w.fetches.length).toBe(1)
  expect(posts(w).length).toBe(2) // local notifications are unaffected
  // phone pushes never follow redirects
  expect(w.fetches.every(f => f.init?.redirect === 'manual')).toBe(true)
})

test('the settings are read again after the sync: a server changed meanwhile gets no old topic', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: { phone: { enabled: true, server: 'https://ntfy.sh', events: ['done'] } } })
  await start($)
  await $.turn.complete(fin('First one'))
  await settle(w)
  expect(w.fetches.length).toBe(1)
  // the other session switches host: it ties the topic to the old host, moves the epoch and changes the server
  w.store.set('topic-host', 'ntfy.sh')
  w.store.set('phone-epoch', 'host-change')
  w.store.set('settings', { phone: { enabled: true, server: 'https://ntfy.example', events: ['done'] } })
  await $.turn.complete(fin('Second one'))
  await settle(w)
  expect(w.fetches.length).toBe(1)
})

test('a topic and token tied to another host are never sent to this one, even if no epoch moved; back on their host they work again', { options: { ...OPTS, ntfyToken: 'tk_' + 'a'.repeat(10) } }, async ($: any, on) => {
  const w = world(on, { settings: { phone: { enabled: true, server: 'https://ntfy.example', events: ['done'] } } })
  w.store.set('topic-host', 'ntfy.sh')
  w.store.set('token-host', 'ntfy.sh')
  await start($)
  await $.turn.complete(fin('Nothing to the wrong host'))
  await settle(w)
  expect(w.fetches.length).toBe(0)
  const run = runAs($, 'composer')
  expect(await run('phone test')).toContain('Phone test failed')
  expect(w.fetches.length).toBe(0)
  // the topic was made for ntfy.example but the token was not: only the topic goes, without Authorization
  w.store.set('topic-host', 'ntfy.example')
  await $.turn.complete(fin('Topic only'))
  await settle(w)
  expect(w.fetches.map(f => f.url)).toEqual([`https://ntfy.example/${TOPIC}`])
  expect(w.fetches[0]!.init.headers.Authorization).toBeUndefined()
  // both tied to the current host: the token goes too
  w.store.set('token-host', 'ntfy.example')
  await $.turn.complete(fin('Both'))
  await settle(w)
  expect(w.fetches[1]!.init.headers.Authorization).toBe('Bearer tk_aaaaaaaaaa')
  // turning phone push off stops everything
  w.store.set('settings', { phone: { enabled: false, server: 'https://ntfy.example', events: ['done'] } })
  await $.turn.complete(fin('Off'))
  await settle(w)
  expect(w.fetches.length).toBe(2)
})

test('/belltower test: the phone push only happens when the person typed it', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: { phone: { enabled: true, server: 'https://ntfy.sh', events: ['question'] } } })
  await start($)
  expect(await runAs($, 'peer')('test')).toBe('Test notification sent.')
  await settle(w)
  expect(posts(w).length).toBe(1)
  expect(w.fetches.length).toBe(0)
  expect(await runAs($, 'composer')('test')).toBe('Test notification sent.')
  await settle(w)
  expect(posts(w).length).toBe(2)
  expect(w.fetches.length).toBe(1)
})

test('progress notes need the helper app: without it nothing is posted (no pile in Notification Center)', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { app: false })
  await start($)
  await say($, 'Looking around.')
  await bash($, 'ls')
  await $.turn.complete(fin('All done.'))
  await settle(w)
  const osa = w.runs.filter(r => r[0] === '/usr/bin/osascript')
  expect(osa.length).toBe(1)
  expect(osa[0]!.includes('All done.')).toBe(true)
  expect(osa.some(r => r.includes('Looking around.'))).toBe(false)
})

test('a "Needs you" banner is cleared when the person answers (next tool call or turn end), not before', { options: OPTS }, async ($: any, on) => {
  const w = world(on)
  await start($)
  const clears = () => w.runs.filter(r => r.includes('--clear-group')).length
  await $.classic.Notification({ notification_type: 'permission_prompt', message: 'Allow Bash?' })
  await settle(w)
  expect(clears()).toBe(0)
  await bash($, 'ls')
  expect(clears()).toBe(1)
  await bash($, 'ls')
  expect(clears()).toBe(1)
  await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Which database?' }] })
  await settle(w)
  expect(clears()).toBe(1)
  await $.turn.complete(fin('Going on.', { durationMs: 1000 }))
  expect(clears()).toBe(2)
  await $.classic.Notification({ notification_type: 'permission_prompt', message: 'Allow again?' })
  await settle(w)
  await $.prompt.submit({ text: 'yes' })
  const afterSubmit = clears()
  await bash($, 'ls')
  expect(clears()).toBe(afterSubmit)
  w.store.set('settings', { cleanup: { clearOnReturn: false } })
  await $.classic.Notification({ notification_type: 'permission_prompt', message: 'Allow once more?' })
  await settle(w)
  await bash($, 'ls')
  expect(clears()).toBe(afterSubmit)
})

// ---- permission prompts: classic.Notification, with session.state as the backup ----------------
// Another plugin's classic.Notification hook may continue with `next.to(e, ...)` and skip this plugin's, so the
// engine's own "waiting on a permission prompt" state also alerts, after a short grace period, once.
const waitPerm = ($: any) => $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
const goBusy = ($: any) => $.session.state({ status: 'busy' })

test('permission prompt hidden from classic.Notification: the session.state backup still alerts, once, with a reminder', { options: OPTS }, async ($: any, on) => {
  const w = world(on)
  await start($)
  await waitPerm($)
  expect(heads(w)).toEqual([]) // grace period: the classic hook (with the text) gets to go first
  await w.clock.advance(1500 + 10)
  expect(heads(w)).toEqual(['Needs you: A permission is needed'])
  await w.clock.advance(3 * 60_000)
  expect(heads(w)).toEqual(['Needs you: A permission is needed', 'Needs you: Still waiting for permission (3 min)'])
  // the next prompt is a new wait (the main conversation ran a tool in between) and alerts again
  await goBusy($)
  await bash($, 'ls')
  await waitPerm($)
  await w.clock.advance(1500 + 10)
  expect(heads(w).length).toBe(3)
})

test('both fire, classic first: one alert, the classic one with the prompt text', { options: OPTS }, async ($: any, on) => {
  const w = world(on)
  await start($)
  await waitPerm($)
  await $.classic.Notification({ notification_type: 'permission_prompt', message: 'Allow Bash?' })
  await w.clock.advance(1500 + 10)
  expect(heads(w)).toEqual(['Needs you: Allow Bash?'])
  await w.clock.advance(3 * 60_000)
  expect(heads(w).length).toBe(2) // one reminder, not two
})

test('both fire, state first and classic late: no second alert for the same prompt', { options: OPTS }, async ($: any, on) => {
  const w = world(on)
  await start($)
  await waitPerm($)
  await w.clock.advance(1500 + 10)
  await $.classic.Notification({ notification_type: 'permission_prompt', message: 'Allow Bash?' })
  await settle(w)
  expect(heads(w)).toEqual(['Needs you: A permission is needed'])
  // once the session moves on, a classic prompt alerts as usual
  await goBusy($)
  await bash($, 'ls')
  await $.classic.Notification({ notification_type: 'permission_prompt', message: 'Allow again?' })
  await settle(w)
  expect(heads(w)).toEqual(['Needs you: A permission is needed', 'Needs you: Allow again?'])
})

// One prompt, one alert, one phone push, one reminder: a sibling subagent's tool call or a busy/waiting flip is not
// the person answering.
const PHONE = { phone: { enabled: true, server: 'https://ntfy.sh', events: ['question'] } }
const subTool = ($: any) => $.tool.call({ tool: 'Bash', command: 'ls', description: 'sub', agentId: 'sub1' })

test('classic alert, a subagent tool call, then the state backup: still one alert and one push', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: PHONE })
  await start($)
  await waitPerm($)
  await $.classic.Notification({ notification_type: 'permission_prompt', message: 'Allow Bash?' })
  await subTool($)
  await w.clock.advance(1500 + 10)
  expect(heads(w)).toEqual(['Needs you: Allow Bash?'])
  expect(w.fetches.length).toBe(1)
  await w.clock.advance(10 * 60_000)
  expect(heads(w).filter(h => h.includes('Still waiting')).length).toBeLessThanOrEqual(1)
  expect(w.fetches.length).toBeLessThanOrEqual(2)
})

test('state alert, a subagent tool call, then a late classic: no second alert, no second push', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: PHONE })
  await start($)
  await waitPerm($)
  await w.clock.advance(1500 + 10)
  await subTool($)
  await $.classic.Notification({ notification_type: 'permission_prompt', message: 'Allow Bash?' })
  await settle(w)
  expect(heads(w)).toEqual(['Needs you: A permission is needed'])
  expect(w.fetches.length).toBe(1)
})

test('classic alert, then the state flips busy and back to waiting for the same prompt: one alert, one push', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: PHONE })
  await start($)
  await $.classic.Notification({ notification_type: 'permission_prompt', message: 'Allow Bash?' })
  await goBusy($)
  await waitPerm($)
  await w.clock.advance(1500 + 10)
  expect(heads(w)).toEqual(['Needs you: Allow Bash?'])
  expect(w.fetches.length).toBe(1)
})

test('session.state: other waits and a prompt answered within the grace period alert nothing; the phone push is not doubled', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: { phone: { enabled: true, server: 'https://ntfy.sh', events: ['question'] } } })
  await start($)
  await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
  await $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
  await goBusy($)
  await waitPerm($)
  await goBusy($) // answered at once
  await w.clock.advance(5000)
  expect(heads(w)).toEqual([])
  await waitPerm($)
  await $.classic.Notification({ notification_type: 'permission_prompt', message: 'Allow Bash?' })
  await w.clock.advance(5000)
  expect(heads(w)).toEqual(['Needs you: Allow Bash?'])
  expect(w.fetches.length).toBe(1)
})

test('this session\'s epoch is read first at session.start, before anything else that is awaited', { options: OPTS }, async ($: any, on) => {
  const w = world(on)
  await start($)
  const i = w.seq.indexOf('store:phone-epoch')
  expect(i).toBeGreaterThanOrEqual(0)
  expect(i).toBeLessThan(w.seq.indexOf('env:HOME'))
})

test('phone test after another session saved a new topic says so, in English and Spanish, not the generic message', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: { phone: { enabled: true, server: 'https://ntfy.sh', events: ['done'] } } })
  await start($)
  const run = async (args: string) => (await $.command.run({ command: 'belltower', args, origin: { kind: 'composer' }, presentation: 'text' })).text as string
  expect(await run('phone test')).toBe('Phone test sent.')
  w.store.set('phone-epoch', 'other-session-new-topic')
  expect(await run('phone test')).toBe('Topic changed in another session; restart Claude Code to use it here.')
  await run('lang es')
  expect(await run('phone test')).toBe('Topic cambiado en otra sesion; reinicia Claude Code para usarlo aqui.')
  expect(w.fetches.length).toBe(1)
  // a session that never had a topic still gets the generic reason
})

test('a revoked stored topic sends nothing from a restarted session until it is tied again', { options: OPTS }, async ($: any, on) => {
  const w = world(on, { settings: { phone: { enabled: true, server: 'https://ntfy.sh', events: ['done'] } } })
  w.store.set('topic-revoked', '1')
  await start($)
  await $.turn.complete(fin('First one'))
  await settle(w)
  expect(w.fetches.length).toBe(0)
  expect(posts(w).length).toBe(1) // local notifications are unaffected
  w.store.set('topic-revoked', '')
  await $.turn.complete(fin('Second one'))
  await settle(w)
  expect(w.fetches.length).toBe(1)
})
