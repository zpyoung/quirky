import { looksSecret } from './bots/bot-memory-lines'
import { holdsSecretPattern } from './crash-report-redaction'
import {
  holdsNamedCredential,
  withoutKnownCredentials
} from './fork-loops/loop-credential-redaction'

/** Whether any line of `text` looks like it carries a password, token or key. */
export function looksLikeCredential(text: string): boolean {
  return (
    holdsSecretPattern(text) ||
    withoutKnownCredentials(text) !== text ||
    holdsNamedCredential(text) ||
    text.split('\n').some(looksSecret)
  )
}
