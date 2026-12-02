import { serviceRequestHeaders, type ServiceEndpoint } from './plugin-service-readiness'

export const SERVICE_EVENT_MAX_BYTES = 1024 * 1024
export const SERVICE_EVENT_RECONNECT_DELAYS_MS = [1_000, 5_000, 30_000] as const

export type PluginServiceSseEvent = { event: string; data: string; id?: string }

type SseStreamOptions = {
  endpoint: ServiceEndpoint
  path: string
  onEvent: (event: PluginServiceSseEvent) => void
  log: (message: string) => void
  reconnectDelaysMs?: readonly number[]
  fetchImpl?: typeof fetch
}

/** Incremental SSE parser: feeds lines, dispatches an event on each blank line. */
class SseEventParser {
  lastEventId: string | undefined
  private event = ''
  private data: string[] = []
  private dataBytes = 0
  private id: string | undefined
  private oversize = false

  constructor(
    private readonly dispatch: (event: PluginServiceSseEvent) => void,
    private readonly log: (message: string) => void
  ) {}

  line(line: string): void {
    if (line === '') {
      this.flush()
      return
    }
    if (line.startsWith(':')) {
      return
    }
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) {
      value = value.slice(1)
    }
    if (field === 'event') {
      this.event = value
    } else if (field === 'id') {
      this.id = value
      this.lastEventId = value
    } else if (field === 'data') {
      this.dataBytes += Buffer.byteLength(value) + 1
      if (this.dataBytes > SERVICE_EVENT_MAX_BYTES) {
        this.oversize = true
        this.data = []
      } else if (!this.oversize) {
        this.data.push(value)
      }
    }
  }

  /** A single line already past the cap: the event it belongs to is dropped. */
  markOversize(): void {
    this.oversize = true
    this.data = []
  }

  private flush(): void {
    if (this.oversize) {
      this.log('service event dropped: over 1 MiB')
    } else if (this.data.length > 0) {
      this.dispatch({
        event: this.event || 'message',
        data: this.data.join('\n'),
        ...(this.id !== undefined ? { id: this.id } : {})
      })
    }
    this.event = ''
    this.data = []
    this.dataBytes = 0
    this.id = undefined
    this.oversize = false
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true }
    )
  })
}

/**
 * Subscribes to a service's SSE endpoint and reconnects with `Last-Event-ID` until stopped.
 * Returns a stop function.
 */
export function startPluginServiceEvents(options: SseStreamOptions): () => void {
  const controller = new AbortController()
  void runStream(options, controller.signal)
  return () => controller.abort()
}

async function runStream(options: SseStreamOptions, signal: AbortSignal): Promise<void> {
  const delays = options.reconnectDelaysMs ?? SERVICE_EVENT_RECONNECT_DELAYS_MS
  const fetchImpl = options.fetchImpl ?? fetch
  let lastEventId: string | undefined
  let failures = 0
  while (!signal.aborted) {
    try {
      const response = await fetchImpl(`http://127.0.0.1:${options.endpoint.port}${options.path}`, {
        headers: {
          ...serviceRequestHeaders(options.endpoint),
          Accept: 'text/event-stream',
          ...(lastEventId !== undefined ? { 'Last-Event-ID': lastEventId } : {})
        },
        redirect: 'manual',
        signal
      })
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel().catch(() => undefined)
        throw new Error(`events endpoint answered ${response.status}`)
      }
      failures = 0
      const parser = new SseEventParser(options.onEvent, options.log)
      parser.lastEventId = lastEventId
      try {
        await readStream(response.body, parser)
      } finally {
        lastEventId = parser.lastEventId
      }
    } catch (error) {
      if (signal.aborted) {
        return
      }
      options.log(
        `service event stream error: ${error instanceof Error ? error.message : String(error)}`
      )
    }
    if (signal.aborted) {
      return
    }
    await sleep(delays[Math.min(failures, delays.length - 1)] ?? 1_000, signal)
    failures += 1
  }
}

async function readStream(body: ReadableStream<Uint8Array>, parser: SseEventParser): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        return
      }
      buffer += decoder.decode(value, { stream: true })
      for (;;) {
        const match = /\r\n|\n|\r(?!$)/.exec(buffer)
        if (!match) {
          break
        }
        parser.line(buffer.slice(0, match.index))
        buffer = buffer.slice(match.index + match[0].length)
      }
      if (buffer.length > SERVICE_EVENT_MAX_BYTES) {
        parser.markOversize()
        buffer = ''
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
