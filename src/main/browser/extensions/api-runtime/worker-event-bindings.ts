import type { WorkerEvent } from './worker-events'

// Serialized into the private shim alongside the method bindings.
export function createWorkerEventBindings(
  endpoint: string,
  token: string,
  prefix: string,
  persistentEvents: readonly WorkerEvent[] = []
) {
  type Listener = (...args: unknown[]) => unknown
  const subscribers = new Map<WorkerEvent, Set<Listener>>()
  type RequestSubscription = { id: number; event: WorkerEvent; filter: unknown; extra?: unknown }
  const requests = new Map<Listener, Map<WorkerEvent, RequestSubscription>>()
  const requestCallbacks = new Map<number, Listener>()
  let nextRequestId = 0
  const persistent = new Set(persistentEvents)
  const post = globalThis.fetch.bind(globalThis)
  const debug = console.debug.bind(console)
  const warn = console.error.bind(console)
  const encoder = new TextEncoder()
  let stream: AbortController | undefined
  let scheduled = false
  let opening = Promise.resolve()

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
          const payload: { event: WorkerEvent; args: unknown[] } = JSON.parse(line)
          if (payload.event.startsWith('webRequest.')) {
            const id = payload.args[1]
            const listener = typeof id === 'number' ? requestCallbacks.get(id) : undefined
            if (listener) {
              deliver(listener, [payload.args[0]])
            }
            continue
          }
          const listeners = subscribers.get(payload.event)
          if (listeners) {
            // Changes during a listener must not mutate this dispatch.
            const snapshot = [...listeners]
            for (const listener of snapshot) {
              deliver(listener, payload.args)
            }
          }
        }
      }
    } finally {
      reader.releaseLock()
    }
  }

  function deliver(listener: Listener, args: unknown[]): void {
    try {
      Promise.resolve(listener(...args)).catch(warn)
    } catch (error) {
      warn(error)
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
    const webRequests = [...requests.values()].flatMap((byEvent) => [...byEvent.values()])
    const events = [
      ...new Set([...persistent, ...subscribers.keys(), ...webRequests.map(({ event }) => event)])
    ]
    // Main sees the digest via Chromium's native worker observer, never the capability nonce.
    debug(`${prefix}${digest}`)
    const body = JSON.stringify({
      token,
      method: 'events.open',
      args: [{ nonce, events, webRequests }]
    })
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

  if (persistent.size) {
    // One navigation produces several events in the same native loading turn.
    update()
  }
  const bind = (name: WorkerEvent) => ({
    addListener(listener: Listener, filter?: unknown, extra?: unknown): void {
      if (typeof listener !== 'function') {
        throw new TypeError('Expected a listener function')
      }
      if (name.startsWith('webRequest.')) {
        if (
          typeof filter !== 'object' ||
          filter === null ||
          !('urls' in filter) ||
          !Array.isArray(filter.urls) ||
          !filter.urls.length ||
          filter.urls.length > 128 ||
          (extra !== undefined &&
            (!Array.isArray(extra) ||
              extra.some(
                (flag) =>
                  flag !== 'requestHeaders' && flag !== 'responseHeaders' && flag !== 'extraHeaders'
              )))
        ) {
          throw new TypeError('Expected URL filters and read-only webRequest options')
        }
        const byEvent = requests.get(listener) ?? new Map<WorkerEvent, RequestSubscription>()
        if (byEvent.has(name)) {
          return
        }
        if (requestCallbacks.size >= 64) {
          throw new TypeError('Too many webRequest listeners')
        }
        const id = ++nextRequestId
        byEvent.set(name, { id, event: name, filter, extra })
        requests.set(listener, byEvent)
        requestCallbacks.set(id, listener)
        update()
        return
      }
      const listeners = subscribers.get(name)
      if (listeners) {
        listeners.add(listener)
      } else {
        subscribers.set(name, new Set([listener]))
        if (!persistent.has(name)) {
          update()
        }
      }
    },
    removeListener(listener: Listener): void {
      const byEvent = requests.get(listener)
      const request = byEvent?.get(name)
      if (request && byEvent) {
        requestCallbacks.delete(request.id)
        byEvent.delete(name)
        if (!byEvent.size) {
          requests.delete(listener)
        }
        update()
        return
      }
      const listeners = subscribers.get(name)
      if (listeners?.delete(listener) && !listeners.size) {
        subscribers.delete(name)
        if (!persistent.has(name)) {
          update()
        }
      }
    },
    hasListener: (listener: Listener): boolean =>
      requests.get(listener)?.has(name) === true || subscribers.get(name)?.has(listener) === true,
    hasListeners: (): boolean =>
      subscribers.has(name) || [...requests.values()].some((byEvent) => byEvent.has(name))
  })
  return {
    bind,
    ready: () =>
      new Promise<void>((resolve) => {
        queueMicrotask(() => void opening.then(resolve))
      })
  }
}
