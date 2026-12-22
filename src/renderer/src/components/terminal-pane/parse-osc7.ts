// OSC 7 — "report current working directory". Shells (bash/zsh, plus the
// typical PROMPT_COMMAND / precmd one-liner) emit
//
//     \x1b]7;file://<host>/<percent-encoded-path>\x07   (or ST terminator)
//
// on every prompt so terminal emulators can track the live cwd. xterm's
// parser strips the leading `\x1b]7;` and trailing BEL/ST before handing us
// the payload, so `data` here is just the `file://...` URI.

import { escapeLiteralPercent } from '../../../../shared/file-uri-path'
import { hasNulCharacter } from '../../../../shared/osc7-path-text'

// [\s\S]: a raw newline in a folder name is part of the path (nushell sends it unencoded).
const OSC7_URI = /^file:\/\/[^/]*(\/[\s\S]*)$/

/**
 * Parse an OSC 7 payload and return the decoded path, or null if the payload
 * is not a file URI we recognize. Returns the path a `cwd` option of
 * `child_process.spawn` / `node-pty` would accept.
 */
export function parseOsc7(data: string): string | null {
  const match = OSC7_URI.exec(data)
  if (!match) {
    return null
  }
  let path: string
  try {
    path = decodeURIComponent(escapeLiteralPercent(match[1]))
  } catch {
    return null
  }
  if (!path || hasNulCharacter(path)) {
    return null
  }
  return path
}
