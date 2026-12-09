const TRANSCRIPTION_PATH = '/audio/transcriptions'

function allowsCleartext(hostname: string): boolean {
  const host = hostname.endsWith('.') ? hostname.slice(0, -1) : hostname
  if (
    host === 'localhost' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    /^\[f[cd][0-9a-f]{2}:/.test(host)
  ) {
    return true
  }
  // URL has already normalized IPv4 literals to four decimal octets.
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host)
  if (!ipv4) {
    return false
  }
  const first = Number(ipv4[1])
  const second = Number(ipv4[2])
  return (
    first === 10 ||
    first === 127 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  )
}

/** Accepts a base like `https://api.groq.com/openai/v1` or the full transcriptions URL. */
export function openAiCompatibleTranscriptionUrl(baseUrl: string): string {
  let url: URL
  try {
    url = new URL(baseUrl.trim())
  } catch {
    throw new Error('Enter a full base URL, such as https://api.groq.com/openai/v1')
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && allowsCleartext(url.hostname))) {
    throw new Error('Use https:// for the base URL. http:// is only allowed on local networks.')
  }
  // fetch refuses these, and its error would echo the password.
  if (url.username || url.password) {
    throw new Error('Put the key in the API Key field, not in the base URL')
  }
  // A linear scan: /\/+$/ backtracks quadratically on long slash runs, and this runs per keystroke.
  const pathname = url.pathname
  let end = pathname.length
  while (end > 0 && pathname[end - 1] === '/') {
    end--
  }
  const path = pathname.slice(0, end)
  url.pathname = path.endsWith(TRANSCRIPTION_PATH) ? path : `${path}${TRANSCRIPTION_PATH}`
  return url.toString()
}

/** Whether a saved key may be reused: both base URLs must reach the same valid endpoint. */
export function isSameOpenAiCompatibleEndpoint(savedBaseUrl: string, baseUrl: string): boolean {
  try {
    return (
      openAiCompatibleTranscriptionUrl(savedBaseUrl) === openAiCompatibleTranscriptionUrl(baseUrl)
    )
  } catch {
    return false
  }
}
