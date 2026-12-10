import { stripAnsiEscapeSequences } from '../../shared/ansi-escape-sequences'
import {
  isHostAccountSignInPage,
  type HostAccountSignInPrompt
} from '../../shared/host-account-sign-in'

export const CODEX_DEVICE_AUTH_TIMEOUT_MS = 900_000

export function parseCodexDeviceAuthPrompt(
  output: string
): Extract<HostAccountSignInPrompt, { provider: 'codex' }> | null {
  const plain = stripAnsiEscapeSequences(output)
  const marker = /one-time code[^\n]*\n\s*([A-Z0-9]{4,}(?:-[A-Z0-9]{4,})+)\s/i.exec(plain)
  if (!marker) {
    return null
  }
  for (const [url] of plain.slice(0, marker.index).matchAll(/https:\/\/\S+/g)) {
    if (isHostAccountSignInPage('codex', url)) {
      return { provider: 'codex', url, userCode: marker[1] }
    }
  }
  return null
}
