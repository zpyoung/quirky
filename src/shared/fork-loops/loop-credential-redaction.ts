import { stripCredentialsFromMessage } from '../git-remote-error'

const WEB_TOKEN = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]*)?/g
// Stripe, npm, Hugging Face, Google, GitHub and GitLab keys.
const PROVIDER_TOKEN =
  /\b(?:[rs]k_(?:live|test)_[A-Za-z0-9]{10,}|(?:npm|hf)_[A-Za-z0-9]{30,}|AIza[A-Za-z0-9_-]{30,}|ya29\.[A-Za-z0-9_-]{10,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,})/g
// The crash redactor misses prefixed names such as GITHUB_TOKEN and command flags.
// Starts at the keyword, because trying every prefix takes a second on 256 KiB of `token`.
const SECRET_ASSIGNMENT =
  /((?:token|secret|passw(?:or)?d|credential|authorization|cookie|api[_-]?key|access[_-]?key)[A-Za-z0-9_-]{0,64}\\?["']?\s*(?:=>|[:=])\s*|--?[A-Za-z0-9-]{0,64}(?:token|secret|password|api-?key)\s+(?!=>|[:=]))(?:(?:Bearer|Basic|Token)\s+)?(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi

/** Removes credentials known by their own shape: provider keys, web tokens and logins in any URL. */
export function withoutKnownCredentials(text: string): string {
  return stripCredentialsFromMessage(text)
    .replace(WEB_TOKEN, '[redacted-secret]')
    .replace(PROVIDER_TOKEN, '[redacted-secret]')
}

/** Removes values that a name such as `GITHUB_TOKEN=`, `Authorization:` or `--password` gives away. */
export function withoutNamedCredentials(text: string): string {
  return text.replace(SECRET_ASSIGNMENT, '$1[redacted]')
}
