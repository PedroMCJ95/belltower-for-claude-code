import { expect, test } from 'claude-code/testing'
import { compileMilestones, defaults, inQuietHours, isHttpsServer, isMilestone, normalize } from './settings'

test('garbage and old values fall back to defaults', () => {
  expect(normalize(undefined)).toEqual(defaults())
  expect(normalize('nope')).toEqual(defaults())
  expect(normalize([1, 2])).toEqual(defaults())
  const s = normalize({
    version: 0, language: 'fr', level: 'loud', unknownKey: 1, minTurnSeconds: 'x', progressGapSeconds: -5,
    events: { progress: 'yes', done: false, bogus: true }, quietHours: { enabled: 1, start: '25:99', end: '07:30' },
    sounds: { done: 'bad/../name', error: 'Hero' }, milestones: 'x', extraMilestones: [1, 'ok'],
    cleanup: { ttlMinutes: 99999, clearOnReturn: 'no', replaceProgress: false },
    phone: { enabled: true, channel: 'sms', server: 'javascript:alert(1)', content: 'x', events: ['done', 'zzz'] },
  }) as any
  const d = defaults()
  expect(s.language).toBe('en')
  expect(s.level).toBe('all')
  expect(s.unknownKey).toBe(undefined)
  expect(s.minTurnSeconds).toBe(d.minTurnSeconds)
  expect(s.progressGapSeconds).toBe(d.progressGapSeconds)
  expect(s.events.progress).toBe(true)
  expect(s.events.done).toBe(false)
  expect(s.quietHours).toEqual({ enabled: false, start: '22:00', end: '07:30' })
  expect(s.sounds.done).toBe('Pop')
  expect(s.sounds.error).toBe('Hero')
  expect(s.milestones).toEqual(d.milestones)
  expect(s.extraMilestones).toEqual(['ok'])
  expect(s.cleanup).toEqual({ ttlMinutes: 30, clearOnReturn: true, replaceProgress: false })
  expect(s.phone.enabled).toBe(true)
  expect(s.phone.channel).toBe('ntfy')
  expect(s.phone.server).toBe('')
  expect(s.phone.content).toBe('type')
  expect(s.phone.events).toEqual(['done'])
})

test('cleanup ttl accepts 0..1440 only', () => {
  expect(normalize({ cleanup: { ttlMinutes: 0 } }).cleanup.ttlMinutes).toBe(0)
  expect(normalize({ cleanup: { ttlMinutes: 1440 } }).cleanup.ttlMinutes).toBe(1440)
  expect(normalize({ cleanup: { ttlMinutes: 1441 } }).cleanup.ttlMinutes).toBe(30)
  expect(normalize({ cleanup: { ttlMinutes: -1 } }).cleanup.ttlMinutes).toBe(30)
})

test('default milestones match real work and skip dry runs', () => {
  const s = defaults()
  for (const c of ['git push origin main', 'git -C /x push', 'gh pr create --fill', 'gh pr merge 3', 'gh release create v1', 'npm publish', 'pnpm publish', 'yarn publish', 'cargo publish', 'docker push img:1', 'vercel deploy --prod', 'netlify deploy', 'fly deploy', 'kubectl apply -f a.yaml', 'terraform apply', 'rsync -av dist/ user@host.example:/srv/', 'scp a.txt host.example:/tmp']) {
    expect(isMilestone(c, s)).toBe(true)
  }
  for (const c of ['git push --dry-run', 'npm publish --dry-run', 'terraform apply --help', 'gh pr create --help', 'rsync -av --dry-run a user@h.example:/b', 'git status', 'ls', '']) {
    expect(isMilestone(c, s)).toBe(false)
  }
  expect(isMilestone(undefined, s)).toBe(false)
})

test('user milestones work and an invalid regex is ignored without throwing', () => {
  const s = { milestones: [], extraMilestones: ['(unclosed', '\\bmake\\s+ship\\b'] }
  expect(compileMilestones(s.extraMilestones).length).toBe(1)
  expect(isMilestone('make ship now', s)).toBe(true)
  expect(isMilestone('make build', s)).toBe(false)
})

test('quiet hours, including a window that wraps midnight', () => {
  const at = (h: number, m: number) => new Date(2026, 0, 15, h, m).getTime()
  const wrap = { enabled: true, start: '22:00', end: '08:00' }
  expect(inQuietHours(at(23, 0), wrap)).toBe(true)
  expect(inQuietHours(at(3, 0), wrap)).toBe(true)
  expect(inQuietHours(at(8, 0), wrap)).toBe(false)
  expect(inQuietHours(at(12, 0), wrap)).toBe(false)
  expect(inQuietHours(at(21, 59), wrap)).toBe(false)
  const day = { enabled: true, start: '13:00', end: '15:00' }
  expect(inQuietHours(at(14, 0), day)).toBe(true)
  expect(inQuietHours(at(16, 0), day)).toBe(false)
  expect(inQuietHours(at(23, 0), { ...wrap, enabled: false })).toBe(false)
})

test('isMilestone stays fast on huge commands (bounded input, no per-word lookahead)', () => {
  const s = defaults()
  const time = (cmd: string): number => {
    const t0 = performance.now()
    isMilestone(cmd, s)
    return performance.now() - t0
  }
  const heredoc = "cat > f <<'EOF'\n" + 'git status and git log and gh pr view 1\n'.repeat(5600) + 'EOF\n' // ~220 KB
  expect(heredoc.length).toBeGreaterThan(210_000)
  expect(time(heredoc)).toBeLessThan(100)
  expect(time('git '.repeat(50_000))).toBeLessThan(100)
  expect(time('gh pr '.repeat(40_000))).toBeLessThan(100)
  expect(time('rsync '.repeat(40_000))).toBeLessThan(100)
  expect(time('gh pr view 1; '.repeat(15_000))).toBeLessThan(100)
  // only the start of a command counts: a push buried after 4000 characters is not looked at
  expect(isMilestone('x'.repeat(4100) + '; git push origin main', s)).toBe(false)
  expect(isMilestone('git push origin main; ' + 'x'.repeat(300_000), s)).toBe(true)
  // --dry-run / --help are checked once for the whole (bounded) command
  expect(isMilestone('echo hi && git push --dry-run', s)).toBe(false)
})

test('isHttpsServer accepts a plain https host (port and path allowed) and rejects look-alikes', () => {
  for (const ok of ['https://ntfy.sh', 'https://ntfy.example.org/', 'https://ntfy.example:8443', 'https://a-b.example.com/base/path', 'https://192.168.1.5:8443']) expect(isHttpsServer(ok)).toBe(true)
  const bad = [
    'http://ntfy.sh', 'https://', 'https://evil.example\\.ntfy.sh', 'https://ntfy.sh%2eevil.example', 'https://ntfy.sh/%2e%2e',
    'https://user@ntfy.sh', 'https://user:pw@ntfy.sh', 'https://ntfy .sh', 'https://-bad.example', 'https://bad-.example', 'https://a..b',
    'https://[::1]', 'https://ntfy.sh:99999x', 'https://ntfy.sh?x=1', 'https://ntfy.sh#frag', 'https://' + 'a'.repeat(70) + '.example', `https://${'a.'.repeat(120)}example`, 42, undefined,
  ]
  for (const b of bad) expect(isHttpsServer(b)).toBe(false)
})
