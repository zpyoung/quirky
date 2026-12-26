import { stripCredentialsFromMessage } from '../git-remote-error'

const WEB_TOKEN = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]*)?/g
// OpenAI-style, Stripe, npm, Hugging Face, Google, GitHub and GitLab keys.
const PROVIDER_TOKEN =
  /\b(?:[prs]k-[A-Za-z0-9_-]{16,}|[rs]k_(?:live|test)_[A-Za-z0-9]{10,}|(?:npm|hf)_[A-Za-z0-9]{30,}|AIza[A-Za-z0-9_-]{30,}|ya29\.[A-Za-z0-9_-]{10,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,})/g
// `redis://:p!ss/word@host`: a login without a user name, or with a slash in its password.
// The quotes keep a match inside one value of a JSON line.
const URL_LOGIN = /(:\/\/)[^\s/?#@:["']*:(?!\d{1,5}[/?#"'])[^\s@]{1,1024}@/g
// A signed link needs no login. Outside a URL, `signature=` is ordinary code.
const URL_SECRET =
  /([?&#][\w-]*(?:token|secret|password|api[_-]?key|signature)=)(?!\[redacted\])[^\s&]{6,}/gi
// The crash redactor misses prefixed names such as GITHUB_TOKEN and command flags.
// Starts at the keyword, because trying every prefix takes a second on 256 KiB of `token`.
const SECRET_ASSIGNMENT =
  /((?:token|secret|passw(?:or)?d|credential|authorization|cookie|api[_-]?key|access[_-]?key)[A-Za-z0-9_-]{0,64}\\?["']?\s*(?:=>|[:=])\s*|--?[A-Za-z0-9-]{0,64}(?:token|secret|password|api-?key)\s+(?!=>|[:=]))(?:(?:Bearer|Basic|Token)\s+)?("[^"]*"|'[^']*'|[^\s,;&]+)/gi
/** The whole name is a credential's: `GITHUB_TOKEN=` or `--password `, not `tokenLimit =`. */
const CREDENTIAL_NAME =
  /(?:token|secret|passw(?:or)?d|credential|authorization|cookie|api[_-]?key|access[_-]?key)\\?["']?\s*(?:=>|[:=]|(?<=\s))\s*$/i
/** A literal with a digit in it, which a word, a placeholder or most code is not. */
const SECRET_VALUE = /^\\?["']?(?=[^"']*\d)[^\s()[\]{}<>$`"']{6,}/
const SHELL_VALUE = /^[A-Z_-]+=["']?[A-Za-z0-9][^\s()<>$`"']{5,}/
const LOGIN_VALUE = /\b(?:Basic|Bearer|Token)\s+[\w+/=.~-]*(?:\d|[a-z][A-Z])/
const TOKEN_COUNT = /^[\d._/%+~-]+[kKmM]?$/

/** Removes credentials known by their own shape: provider keys, web tokens and logins in any URL. */
export function withoutKnownCredentials(text: string): string {
  return stripCredentialsFromMessage(text)
    .replace(URL_LOGIN, '$1')
    .replace(URL_SECRET, '$1[redacted]')
    .replace(WEB_TOKEN, '[redacted-secret]')
    .replace(PROVIDER_TOKEN, '[redacted-secret]')
}

/** Removes values that a name such as `GITHUB_TOKEN=`, `Authorization:` or `--password` gives away. */
export function withoutNamedCredentials(text: string): string {
  return text.replace(SECRET_ASSIGNMENT, '$1[redacted]')
}

/** For text an agent wrote. Call it before cutting the text, which can hide what gives a token away. */
export function withoutCredentials(text: string): string {
  return withoutNamedCredentials(withoutKnownCredentials(text))
}

/** Whether a name gives away what looks like a real credential. Stricter than the redaction above:
 *  this text is refused, so code and prose that only mention one have to pass. */
export function holdsNamedCredential(text: string): boolean {
  return [...text.matchAll(SECRET_ASSIGNMENT)].some(([whole, name = '', value = '']) => {
    const isCount = /token\W*$/i.test(name) && TOKEN_COUNT.test(value)
    return (
      CREDENTIAL_NAME.test(name) &&
      !isCount &&
      (SECRET_VALUE.test(value) || SHELL_VALUE.test(whole) || LOGIN_VALUE.test(whole))
    )
  })
}
