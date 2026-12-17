import { expect, test } from 'claude-code/testing'
import { clean, firstLine, trailingQuestion } from './sanitize'

// Fake values assembled at run time so no scanner sees a real-looking literal.
const fake = {
  anthropic: 'sk-ant-' + 'FAKE0'.repeat(8),
  openai: 'sk-' + 'FAKE1'.repeat(8),
  ghp: 'ghp_' + 'A1'.repeat(18),
  gho: 'gho_' + 'B2'.repeat(18),
  ghs: 'ghs_' + 'C3'.repeat(18),
  pat: 'github_pat_' + 'D4'.repeat(15),
  slack: 'xoxb-' + '1234567890-' + 'FAKE'.repeat(4),
  aws: 'AKIA' + 'FAKE'.repeat(2) + 'ABCDEFGH',
  jwt: ['eyJ' + 'hbGciOiJIUzI1NiJ9', 'eyJ' + 'zdWIiOiJmYWtlIn0', 'FAKEsignature123'].join('.'),
  long: 'Zx9' + 'qW7eR5tY3uI1oP0aS8dF6gH4jK2lM',
}

test('clean masks every listed secret format', () => {
  for (const [name, v] of Object.entries(fake)) {
    const out = clean(`value ${v} end`)
    expect(out.includes(v)).toBe(false)
    expect(out.includes('•••')).toBe(true)
    expect(name.length > 0).toBe(true)
  }
  expect(clean('Authorization: Bearer abcDEF123456.xyz-_~+/=').includes('abcDEF')).toBe(false)
  const pem = '-----BEGIN ' + 'PRIVATE KEY-----\nMIIFAKEFAKEFAKE\n-----END ' + 'PRIVATE KEY-----'
  expect(clean(`key ${pem} after`)).toBe('key ••• after')
  expect(clean('x\n-----BEGIN ' + 'RSA PRIVATE KEY-----\nMIIFAKE').includes('MIIFAKE')).toBe(false)
})

test('clean masks key=value pairs in English and Spanish', () => {
  expect(clean('password=hunter2 ok')).toBe('password=••• ok')
  expect(clean('API_KEY: "abc def" y')).toBe('API_KEY: ••• y')
  expect(clean('la clave = miSecreta1')).toBe('la clave = •••')
  expect(clean('contraseña: abc')).toBe('contraseña: •••')
  expect(clean('GITHUB_TOKEN=zzz')).toBe('GITHUB_TOKEN=•••')
})

test('clean masks emails, URLs, IPs and home paths', () => {
  expect(clean('mail ana@example.org now')).toBe('mail (email) now')
  expect(clean('see https://example.com/a/b?token=1#x ok')).toBe('see example.com ok')
  expect(clean('see https://user:pw@host.example/x end')).toBe('see host.example end')
  expect(clean('[docs](https://example.com/secret?x=1) here')).toBe('docs here')
  expect(clean('server 192.168.1.20 up')).toBe('server (ip) up')
  expect(clean('edit /Users/someone/demo-app/src/a.ts')).toBe('edit ~/demo-app/src/a.ts')
  expect(clean('in /home/someone/work')).toBe('in ~/work')
  expect(clean('cd /Users/someone')).toBe('cd ~')
})

test('clean strips markdown and code fences, collapses space and truncates', () => {
  expect(clean('# Title\n- **bold** `code` item')).toBe('Title bold code item')
  expect(clean('before ```js\nsecret()\n``` after')).toBe('before after')
  expect(clean('a   b\n\n c')).toBe('a b c')
  const long = clean('word '.repeat(100), 50)
  expect(long.length <= 50).toBe(true)
  expect(long.endsWith('…')).toBe(true)
  expect(clean('short', 50)).toBe('short')
  expect(clean(undefined)).toBe('')
})

test('firstLine and trailingQuestion', () => {
  expect(firstLine('\n  first line here\nsecond')).toBe('first line here')
  expect(trailingQuestion('Done.\n\nShall I deploy?')).toBe('Shall I deploy?')
  expect(trailingQuestion('Shall I? No.\nDone.')).toBe(null)
  expect(trailingQuestion('**Deploy now?**')).toBe('**Deploy now?**')
})

test('clean masks NAME=value for any secret-looking name, quoted or not', () => {
  const v = 'abcdef' + '12'
  for (const line of [`SECRET_KEY=${v}`, `DJANGO_SECRET_KEY=${v}`, `AWS_SECRET_ACCESS_KEY=${v}/ab+cd`, `DB_PASSWORD=${v}`, `STRIPE_KEY=${v}`, `MY_API_TOKEN=${v}`, `client_secret: ${v}`, `access_key = ${v}`]) {
    const out = clean(`run ${line} now`)
    expect(out.includes(v)).toBe(false)
    expect(out.includes('•••')).toBe(true)
  }
  expect(clean('SECRET_KEY=abcdef12 next')).toBe('SECRET_KEY=••• next')
  expect(clean('AWS_SECRET_ACCESS_KEY=wJal/rXUt+nFEMI ok')).toBe('AWS_SECRET_ACCESS_KEY=••• ok')
  expect(clean('{"password": "hunter22", "user": "ana"}')).toBe('{"password": •••, "user": "ana"}')
  expect(clean('{"token":"hunter22"}')).toBe('{"token":•••}')
  expect(clean("{'secret': 'hunter22'}")).toBe("{'secret': •••}")
  expect(clean('sort key is name')).toBe('sort key is name')
})

test('clean masks secret CLI flags and mysql -p', () => {
  expect(clean('cli --token abc123def go')).toBe('cli --token ••• go')
  expect(clean('cli --password=hunter22 go')).toBe('cli --password=••• go')
  expect(clean('cli --api-key "a b c" go')).toBe('cli --api-key ••• go')
  expect(clean('mysql -u root -phunter22 db')).toBe('mysql -u root -p••• db')
  expect(clean('mkdir -p some/dir')).toBe('mkdir -p some/dir')
})

test('clean masks URL credentials for any scheme and Authorization headers', () => {
  const pw = 'hunter' + '22'
  for (const u of [`postgres://admin:${pw}@localhost:5432/db`, `redis://:${pw}@10.0.0.5:6379`, `mongodb+srv://u:${pw}@cluster.example.net/x`, `amqp://guest:${pw}@broker`, `https://u:${pw}@host.example/x`]) {
    const out = clean(`conn ${u} end`)
    expect(out.includes(pw)).toBe(false)
  }
  expect(clean('conn redis://:pw@host end').includes(':pw@')).toBe(false)
  expect(clean('Authorization: Basic dXNlcjpwYXNzd29yZA==').includes('dXNlcj')).toBe(false)
  expect(clean('Authorization: Bearer abcDEF123456').includes('abcDEF')).toBe(false)
})

test('clean masks more vendor token formats and long opaque letter runs', () => {
  const fakes = [
    'sk_live_' + 'Ab12'.repeat(6),
    'sk_test_' + 'Ab12'.repeat(6),
    'rk_live_' + 'Ab12'.repeat(6),
    'glpat-' + 'Ab12'.repeat(6),
    'hf_' + 'AbCd'.repeat(8),
    'npm_' + 'AbCd'.repeat(8),
    'AIza' + 'Ab1-'.repeat(9),
    'QwErTyUiOpAsDfGhJkLzXcVbNmQwErTyUiOp',
  ]
  for (const v of fakes) {
    const out = clean(`token ${v} end`)
    expect(out.includes(v)).toBe(false)
    expect(out.includes('•••')).toBe(true)
  }
})

test('clean stays fast on huge or hostile input (ReDoS guard)', () => {
  const inputs = [
    'a'.repeat(200_000),
    'a.'.repeat(100_000),
    'a1'.repeat(100_000),
    'a@'.repeat(100_000),
    'x_'.repeat(100_000) + '=',
    'http://' + 'a'.repeat(200_000),
    '[' + 'a'.repeat(200_000),
    'secret'.repeat(40_000),
    'a://'.repeat(50_000),
    '-p '.repeat(60_000) + 'mysql ',
    '"'.repeat(200_000),
    ' \n'.repeat(100_000),
    'key='.repeat(60_000),
    'pass'.repeat(50_000),
    'curl '.repeat(40_000) + '-u',
    'curl -u '.repeat(30_000),
    'Authorization: '.repeat(20_000),
    'AccountKey='.repeat(20_000),
  ]
  for (const input of inputs) {
    const t0 = Date.now()
    const out = clean(input)
    expect(Date.now() - t0 < 200).toBe(true)
    expect(out.length <= 170).toBe(true)
  }
  const t1 = Date.now()
  firstLine('word '.repeat(50_000))
  trailingQuestion('word '.repeat(50_000))
  expect(Date.now() - t1 < 200).toBe(true)
})

test('clean masks pass/key forms, curl -u, Azure keys and Authorization: Token', () => {
  const v = 'hunt' + 'er22'
  const cases = [
    `run pass=${v} now`,
    `DB_PASS=${v} node app`,
    `PASS=${v}`,
    `passphrase=${v}`,
    `key=${v}`,
    `ENCRYPTIONKEY=${v}`,
    `masterkey=${v}`,
    `SECRETKEY=${v}`,
    `auth=${v}`,
    `deploy --pass ${v} now`,
    `deploy --pass=${v}`,
    `tool --key ${v} go`,
    `tool --secret-key ${v} go`,
    `curl -u admin:${v} https://host.example/api`,
    `curl -s --user admin:${v} https://host.example/api`,
    `curl -X POST -u "admin:${v}" https://host.example/api`,
    `Authorization: Token ${v}`,
    `Authorization: Token ab`,
    `curl -H "Authorization: Token ${v}" https://host.example`,
  ]
  for (const c of cases) {
    const out = clean(c)
    expect(out.includes(v)).toBe(false)
    expect(out.includes('ab ') && c === 'Authorization: Token ab').toBe(false)
    expect(out.includes('•••')).toBe(true)
  }
  expect(clean('Authorization: Token ab')).toBe('Authorization: Token •••')
  const azure = 'DefaultEndpointsProtocol=https;AccountName=acct;AccountKey=abc/def+ghi/jkl+mno==;EndpointSuffix=core.windows.net'
  const out = clean(azure)
  expect(out.includes('abc/def')).toBe(false)
  expect(out.includes('mno')).toBe(false)
  expect(out.includes('EndpointSuffix')).toBe(true)
})

test('clean leaves normal prose alone', () => {
  expect(clean('Fixed the login bug in src/auth.ts, tests pass')).toBe('Fixed the login bug in src/auth.ts, tests pass')
  expect(clean('Press any key to continue')).toBe('Press any key to continue')
  expect(clean('The key point is that the tests pass')).toBe('The key point is that the tests pass')
  expect(clean('Token budget exceeded, authorization required')).toBe('Token budget exceeded, authorization required')
  expect(clean('curl https://example.org/health returned ok')).toBe('curl example.org returned ok')
  expect(clean('Added a primary key to the users table')).toBe('Added a primary key to the users table')
})

test('clean masks the residual formats of audit 3 and keeps docker ports and mysql ports', () => {
  const masked: [string, string][] = [
    ['docker login -p hunter2 registry.example', 'hunter2'],
    ['mysql -u root -p hunter2 mydb', 'hunter2'],
    ['sqlcmd -S host -U sa -P hunter2', 'hunter2'],
    ['redis-cli -a hunter2 ping', 'hunter2'],
    ['sshpass -p hunter2 ssh host', 'hunter2'],
    ['openssl enc -aes-256-cbc -k hunter2', 'hunter2'],
    ['export PGPASSWORD hunter2', 'hunter2'],
    ['aws configure set aws_secret_access_key hunter2', 'hunter2'],
    ['curl -H "Cookie: sid=hunter2; theme=dark" https://x.example', 'hunter2'],
    ['Set-Cookie: session=hunter2; Path=/; HttpOnly', 'hunter2'],
    ['SECRET_KEY_BASE=hunter2', 'hunter2'],
    ['secret_value=hunter2 password_hash=hunter3', 'hunter2'],
    ['pw=hunter2', 'hunter2'],
    ['postgres://user:p@ss@db.example/app', 'ss@'],
  ]
  for (const [input, secret] of masked) expect(clean(input).includes(secret)).toBe(false)
  expect(clean('docker run -p 8080:80 nginx')).toBe('docker run -p 8080:80 nginx')
  expect(clean('mysql -P 3306 -h db')).toBe('mysql -P 3306 -h db')
  expect(clean('mysql -p -e "select 1"')).toBe('mysql -p -e "select 1"')
  expect(clean('tests pass; the key is in the vault')).toBe('tests pass; the key is in the vault')
})

test('clean hides long ids on purpose, and only real IPv4 addresses', () => {
  expect(clean('Committed 0123456789abcdef0123456789abcdef01234567 on main')).toBe('Committed ••• on main')
  expect(clean('fixed getUserSubscriptionPreferencesForAccount today')).toBe('fixed ••• today')
  expect(clean('server 10.0.0.1 and 999.1.1.1')).toBe('server (ip) and 999.1.1.1')
  expect(clean('version 1.3.14.15.9')).toBe('version 1.3.14.15.9')
})

test('cookie masking hides only the name=value pairs, not prose that mentions a cookie', () => {
  expect(clean('Cookie: sid=abc; commit 3f2a9b1 in src/app.ts')).toBe('Cookie: ••• commit 3f2a9b1 in src/app.ts')
  expect(clean('the cookie: banner now shows')).toBe('the cookie: banner now shows')
  expect(clean('Wrote cookie = true to the config')).toBe('Wrote cookie = true to the config')
  expect(clean('Cookie: session=hunter2; theme=dark')).toBe('Cookie: •••')
  expect(clean('Set-Cookie: session=hunter2; Path=/; HttpOnly').includes('hunter2')).toBe(false)
  expect(clean('curl -H "Cookie: sid=hunter2; theme=dark" https://x.example').includes('hunter2')).toBe(false)
  expect(clean('Cookie: a="hunter2 x"; b=c').includes('hunter2')).toBe(false)
})

test('clean masks Digest authorization and refresh tokens given with a space', () => {
  const d = clean('Authorization: Digest username="a", response="deadbeefcafe", nonce="n1"')
  expect(d.includes('deadbeefcafe')).toBe(false)
  expect(d.includes('n1')).toBe(false)
  expect(clean('refresh_token abc123def456').includes('abc123def456')).toBe(false)
  expect(clean('export refresh_token abc123def456').includes('abc123def456')).toBe(false)
  expect(clean('cli login --refresh-token abc123def456 --verbose').includes('abc123def456')).toBe(false)
  expect(clean('cli login --refresh-token=abc123def456').includes('abc123def456')).toBe(false)
  expect(clean('cli --access_token abc123def456').includes('abc123def456')).toBe(false)
  expect(clean('run --verbose --no-token-cache')).toBe('run --verbose --no-token-cache')
})

test('clean caps the result length and stays fast with a huge max on whitespace runs', () => {
  const big = '\n'.repeat(200_000)
  const t0 = Date.now()
  expect(clean(big, 170_000)).toBe('')
  expect(clean(`a${big}b`, 1e9).length).toBeLessThanOrEqual(200)
  expect(clean('x '.repeat(1000), 1e9).length).toBeLessThanOrEqual(200)
  expect(clean('abc', Number.NaN)).toBe('abc')
  expect(Date.now() - t0).toBeLessThan(2000)
})
