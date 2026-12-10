// Why: real browsers that claim another UA than Chromium's emit different client hints; leaving
// Chromium's hints on a rewritten UA is a sharper mismatch than either signal alone.
export function stripClientHints(headers: Record<string, string>): void {
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase().startsWith('sec-ch-ua')) {
      delete headers[key]
    }
  }
}

// Why: the user-agent request header may already carry a base identity under a
// different case; overwrite the existing key rather than adding a duplicate.
export function setUserAgentHeader(headers: Record<string, string>, value: string): void {
  const existing = Object.keys(headers).find((key) => key.toLowerCase() === 'user-agent')
  headers[existing ?? 'User-Agent'] = value
}

// Why: the outgoing header carries the WebContents UA override, so reading it
// (case-insensitively) tells us which identity a request originated from.
export function currentUserAgent(headers: Record<string, string>): string | undefined {
  const existing = Object.keys(headers).find((key) => key.toLowerCase() === 'user-agent')
  return existing ? headers[existing] : undefined
}
