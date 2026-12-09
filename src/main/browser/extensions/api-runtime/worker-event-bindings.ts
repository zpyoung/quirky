import type { WorkerEvent } from './worker-events'

// Serialized into the private shim alongside the method bindings.
export function createWorkerEventBindings(endpoint: string, token: string, prefix: string) {
  type Listener = (...args: unknown[]) => unknown
  const subscribers = new Map<WorkerEvent, Set<Listener>>()
  const post = globalThis.fetch.bind(globalThis)
  const debug = console.debug.bind(console)
  const warn = console.error.bind(console)
  const parse = JSON.parse.bind(JSON)
  const encoder = new TextEncoder()
  let stream: AbortController | undefined
  let scheduled = false
  let opening = Promise.resolve()
  let gesture: string | undefined

  function dispatch(listener: Listener, args: unknown[], proof: string | undefined): unknown {
    gesture = proof
    try {
      return listener(...args)
    } finally {
      gesture = undefined
    }
  }

  async function consume(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    signal: AbortSignal
  ): Promise<void> {
    const text = new TextDecoder()
    let buffer = ''
    try {
      while (!signal.aborted) {
        const chunk = await reader.read()
        if (chunk.done || signal.aborted) {
          return
        }
        buffer += text.decode(chunk.value, { stream: true })
        let newline: number
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline)
          buffer = buffer.slice(newline + 1)
          if (!line) {
            continue
          }
          const payload: { event: WorkerEvent; args: unknown[]; gesture?: string } = parse(line)
          const listeners = subscribers.get(payload.event)
          if (listeners) {
            // Adds/removes during a listener must not mutate this dispatch.
            const snapshot = [...listeners]
            for (const listener of snapshot) {
              try {
                Promise.resolve(dispatch(listener, payload.args, payload.gesture)).catch(warn)
              } catch (error) {
                warn(error)
              }
            }
          }
        }
      }
    } finally {
      reader.releaseLock()
    }
  }

  async function connect(): Promise<void> {
    stream?.abort()
    const controller = new AbortController()
    stream = controller
    const hex = (bytes: Uint8Array): string =>
      Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    const nonce = hex(crypto.getRandomValues(new Uint8Array(32)))
    const digest = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(nonce))))
    const events = [...subscribers.keys()]
    // Main sees the digest via Chromium's native worker observer, never the capability nonce.
    debug(`${prefix}${digest}`)
    const body = JSON.stringify({ token, method: 'events.open', args: [{ nonce, events }] })
    for (const delay of [0, 25, 100, 250, 500]) {
      if (delay) {
        const tick = Promise.withResolvers<void>()
        setTimeout(tick.resolve, delay)
        await tick.promise
      }
      const response = await post(endpoint, {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'content-type': 'text/plain' },
        signal: controller.signal,
        body
      })
      if (response.status === 409) {
        continue
      }
      if (response.ok && response.body) {
        void consume(response.body.getReader(), controller.signal).catch(() => {})
      }
      return
    }
  }

  function update(): void {
    if (scheduled) {
      return
    }
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      opening = opening.then(connect).catch(() => {})
    })
  }

  const event = (name: WorkerEvent) => ({
    addListener(listener: Listener): void {
      if (typeof listener !== 'function') {
        throw new TypeError('Expected a listener function')
      }
      const listeners = subscribers.get(name)
      if (listeners) {
        listeners.add(listener)
      } else {
        subscribers.set(name, new Set([listener]))
        update()
      }
    },
    removeListener(listener: Listener): void {
      const listeners = subscribers.get(name)
      if (listeners?.delete(listener) && !listeners.size) {
        subscribers.delete(name)
        update()
      }
    },
    hasListener: (listener: Listener): boolean => subscribers.get(name)?.has(listener) === true,
    hasListeners: (): boolean => subscribers.has(name)
  })
  return { event, gesture: () => gesture }
}
