// Masks anything that should never reach a notification (banner, lock screen,
// phone): secrets, e-mail addresses, URLs with parameters, IPs, home paths.

const MASK = '•••'

const PEM = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g
const FENCE = /```[\s\S]*?(?:```|$)/g
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi
const BASIC = /\bBasic\s+[A-Za-z0-9+/=]{8,}/g
const JWT = /\beyJ[\w-]{4,}\.eyJ[\w-]{4,}\.[\w-]{4,}/g
const TOKEN_FORMATS: RegExp[] = [
  /\bsk-ant-[A-Za-z0-9_-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{16,}/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bhf_[A-Za-z0-9]{16,}/g,
  /\bnpm_[A-Za-z0-9]{20,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{8,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
]
// Any scheme with credentials in the authority: scheme://user:pass@host, scheme://:pass@host.
// The password may itself contain an @ (everything up to the last @ of the authority is hidden).
const URL_USERINFO = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/@:]{0,100}:[^\s/]{0,200}@/gi
// NAME=value / "name": "value" where the name ends in a secret-looking word (SECRET_KEY, API_KEY,
// AWS_SECRET_ACCESS_KEY, DB_PASSWORD, GITHUB_TOKEN, "password": "..."). A closing quote after the name is allowed.
const KEY_VALUE =
  /([A-Za-z0-9_]{0,64}(?:password|passwd|pwd|token|secret|api[_-]?key|(?:access|private|auth|signing|client)[_-]?key|_key|clave|contraseña|contrasena)(?:_base|_value|_hash|_data|_string)?)(["']?\s*[:=]\s*)(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'|[^\s,;&}"']+)/gi
// pass=abc, DB_PASS=abc, passphrase=abc, key=abc, AccountKey=base64==, ENCRYPTIONKEY=abc, auth=abc:
// a name that ends in pass / passphrase / key / auth (only with "=", so prose like "tests pass" or
// "the key is" is left alone).
const BARE_KEY_VALUE =
  /([A-Za-z0-9_]{0,64}(?:pass(?:phrase|word|wd)?|pwd|pw|key|auth)s?)(["']?\s*=\s*)(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'|[^\s,;&}"']+)/gi
// --token abc, --password=abc, --pass abc, --key abc, --secret-key abc, --api-key abc ...
const CLI_FLAG =
  /(--(?:(?:refresh|access|id|session|bearer)[-_]?token|token|pass(?:word|wd|phrase)?|secret(?:-?key)?|key|auth|credentials?|api-?key|access-?key|client-secret|auth-token|private-key|cookie)(?:\s+|=))(?!--)(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'|\S+)/gi
// curl -u user:secret, curl --user=user:secret
const CURL_USER =
  /(\bcurl\b[^\n|;&]{0,200}?\s(?:-u|--user)(?:\s+|=))(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'|\S+)/gi
// Authorization: Token abc (any scheme, any length)
const AUTH_HEADER = /(\bAuthorization["']?\s*[:=]\s*(?:[A-Za-z]{2,20}\s+)?)[^\s"',;]+/gi
// Authorization: Digest username="a", response="..." (a Digest value has spaces and commas: hidden to the end of the line)
const DIGEST = /(\b(?:Proxy-)?Authorization["']?\s*[:=]\s*Digest\s+)[^\n]+/gi
// mysql -pSECRET (attached) or mysql -p SECRET (with a space; a value that starts with - is another flag).
const MYSQL_P = /\b((?:mysql|mysqldump|mariadb)\b[^\n|;&]{0,200}?\s-p)(?:\s+(?!-))?\S+/g
// Other tools whose own flag carries a password: sqlcmd -P, redis-cli -a, sshpass -p, openssl -k / -pass,
// docker login -p. (docker run -p is a port mapping and is never touched.)
const TOOL_PASSWORD_FLAGS: RegExp[] = [
  /(\bsqlcmd\b[^\n|;&]{0,200}?\s-P(?:\s+|=))(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'|\S+)/g,
  /(\bredis-cli\b[^\n|;&]{0,200}?\s-a(?:\s+|=))(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'|\S+)/g,
  /(\bsshpass\b[^\n|;&]{0,200}?\s-p(?:\s*|=))(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'|\S+)/g,
  /(\bopenssl\b[^\n|;&]{0,200}?\s-(?:k|pass)(?:\s+|=))(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'|\S+)/g,
  /(\bdocker\s+login\b[^\n|;&]{0,200}?\s-p(?:\s*|=))(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'|\S+)/g,
]
// export PGPASSWORD x / aws configure set aws_secret_access_key x / refresh_token x (the value follows after a space).
const ENV_SPACE = /\b(PGPASSWORD|MYSQL_PWD|aws_secret_access_key|aws_session_token|refresh_token|access_token|id_token)(\s+)(?![=-])\S+/gi
// Cookie: a=b; c=d  /  Set-Cookie: sid=...  Only the chain of name=value pairs is hidden (it stops at the
// first piece that is not a pair), so prose such as "the cookie: banner shows" or "cookie = true" stays.
const COOKIE_PAIR = String.raw`[^\s=;,"']+=(?:"[^"\n]{0,500}"|[^\s;"']*)`
const COOKIE = new RegExp(String.raw`(\b(?:Set-)?Cookie["']?\s*:\s*["']?)${COOKIE_PAIR}(?:;[ \t]*${COOKIE_PAIR}){0,40};?`, 'gi')
const MD_LINK = /\[([^\]]{0,300})\]\([^)]{0,2000}\)/g
const URL_RE = /https?:\/\/(?:[^\s/@]{0,200}@)?([^\s/?#)\]>"']+)[^\s)\]>"']*/gi
const EMAIL = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,}/g
// Four dot-separated numbers, each at most 255, not part of a longer dotted number (a version like 1.3.14.15.9).
const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?!\.?\d)/g
const ipv4 = (m: string): string => (m.split('.').every(o => Number(o) <= 255) ? '(ip)' : m)
const HOME_PATH = /\/(?:Users|home)\/[^/\s]+(?=\/|\s|$)/g
// Any long opaque run; decided in a callback (a lookahead here would be quadratic).
const LONG_RUN = /[A-Za-z0-9_-]{24,}/g
const longRun = (run: string): string => (/\d/.test(run) || run.length >= 32 ? MASK : run)

// Everything is cut to this many characters before any pattern runs, so the work stays
// bounded whatever the input (the result is a few hundred characters at most).
const WORK_LIMIT = 4000

// The result is never longer than this, whatever max a caller asks for: the vignette pattern further
// down is quadratic on long runs of whitespace, so the input must stay at WORK_LIMIT.
const MAX_RESULT = 200

export function clean(text: unknown, maxLen = 170): string {
  const max = Number.isFinite(maxLen) ? Math.min(Math.max(0, Math.floor(maxLen)), MAX_RESULT) : 170
  let t = typeof text === 'string' ? text.slice(0, WORK_LIMIT) : ''
  t = t
    .replace(PEM, MASK)
    .replace(FENCE, ' ')
    .replace(BEARER, `Bearer ${MASK}`)
    .replace(BASIC, `Basic ${MASK}`)
    .replace(JWT, MASK)
  for (const r of TOKEN_FORMATS) t = t.replace(r, MASK)
  for (const r of TOOL_PASSWORD_FLAGS) t = t.replace(r, `$1${MASK}`)
  t = t
    .replace(URL_USERINFO, `$1${MASK}@`)
    .replace(KEY_VALUE, `$1$2${MASK}`)
    .replace(BARE_KEY_VALUE, `$1$2${MASK}`)
    .replace(CLI_FLAG, `$1${MASK}`)
    .replace(CURL_USER, `$1${MASK}`)
    .replace(DIGEST, `$1${MASK}`)
    .replace(AUTH_HEADER, `$1${MASK}`)
    .replace(MYSQL_P, `$1${MASK}`)
    .replace(ENV_SPACE, `$1$2${MASK}`)
    .replace(COOKIE, `$1${MASK}`)
    .replace(MD_LINK, '$1')
    .replace(URL_RE, '$1')
    .replace(EMAIL, '(email)')
    .replace(IPV4, ipv4)
    .replace(HOME_PATH, '~')
    .replace(LONG_RUN, longRun)
    .replace(/^\s*[-*#>]+\s*/gm, '')
    .replace(/[*`]|~~/g, '')
    .replace(/(^|\s)_+|_+(?=\s|$)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length <= max ? t : `${t.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

// First non-empty line of a text, cleaned.
export function firstLine(text: unknown, max = 120): string {
  const line = String(text ?? '')
    .split('\n')
    .map(l => l.trim())
    .find(l => l !== '')
  return clean(line ?? '', max)
}

// Last non-empty line when it ends in a question mark (also closing marks).
export function trailingQuestion(text: unknown): string | null {
  const last =
    String(text ?? '')
      .trim()
      .split('\n')
      .map(l => l.trim())
      .filter(l => l !== '')
      .pop() ?? ''
  return /[?？]\s*[*_)"'»”]*$/.test(last) ? last : null
}
