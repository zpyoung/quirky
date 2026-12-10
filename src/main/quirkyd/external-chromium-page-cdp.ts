import WebSocket from 'ws'
import { z } from 'zod'
import { BrowserError } from '../browser/browser-error'
import type {
  AgentBrowserTab,
  ExternalChromiumBrowserSession
} from './external-chromium-browser-session'

const TIMEOUT_MS = 10_000
const Endpoint = z.object({ cdpUrl: z.string() })
const Attached = z.object({ sessionId: z.string() })
const Reply = z.object({
  id: z.number(),
  result: z.unknown().optional(),
  error: z.object({ message: z.string().optional() }).optional()
})

type SendCdp = (method: string, params?: Record<string, unknown>) => Promise<unknown>

export async function withExternalChromiumPageCdp<T>(
  session: Pick<ExternalChromiumBrowserSession, 'run'>,
  browser: Pick<ExternalChromiumBrowserSession, 'readTabs'>,
  tabId: string,
  run: (send: SendCdp, tab: AgentBrowserTab) => Promise<T>,
  options: { tab?: AgentBrowserTab; timeoutMs?: number } = {}
): Promise<T> {
  const deadline = options.timeoutMs === undefined ? undefined : Date.now() + options.timeoutMs
  const remainingMs = (): number =>
    deadline === undefined ? TIMEOUT_MS : Math.max(1, deadline - Date.now())
  const signal =
    options.timeoutMs === undefined ? undefined : AbortSignal.timeout(options.timeoutMs)
  const { cdpUrl } = Endpoint.parse(await session.run(['get', 'cdp-url'], { signal }))
  const tab =
    options.tab ?? (await browser.readTabs(signal)).find((candidate) => candidate.tabId === tabId)
  signal?.throwIfAborted()
  if (!tab?.targetId) {
    throw new BrowserError('browser_tab_not_found', `Browser tab ${tabId} has no DevTools target.`)
  }
  const endpoint = URL.parse(cdpUrl)
  if (
    endpoint?.protocol !== 'ws:' ||
    !['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname)
  ) {
    throw new BrowserError('browser_error', 'Chromium did not provide a local DevTools endpoint.')
  }
  const socket = new WebSocket(endpoint, { handshakeTimeout: remainingMs() })
  const ready = Promise.withResolvers<void>()
  const pending = new Map<number, (error?: Error, result?: unknown) => void>()
  const disconnected = (): void => {
    const error = new BrowserError('browser_error', 'The Chromium DevTools connection closed.')
    ready.reject(error)
    for (const finish of pending.values()) {
      finish(error)
    }
  }
  socket.once('open', ready.resolve)
  socket.on('error', disconnected)
  socket.once('close', disconnected)
  socket.on('message', (data) => {
    try {
      const raw: unknown = JSON.parse(data.toString())
      const reply = Reply.safeParse(raw)
      if (reply.success) {
        const { id, error, result } = reply.data
        pending.get(id)?.(
          error
            ? new BrowserError('browser_error', error.message ?? 'DevTools command failed.')
            : undefined,
          result
        )
      }
    } catch {
      // CDP events and malformed frames cannot settle a command.
    }
  })
  let nextId = 0
  const request = (
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string
  ): Promise<unknown> => {
    const id = ++nextId
    const { promise, resolve, reject } = Promise.withResolvers<unknown>()
    const finish = (error?: Error, result?: unknown): void => {
      clearTimeout(timer)
      pending.delete(id)
      if (error) {
        reject(error)
      } else {
        resolve(result)
      }
    }
    const timer = setTimeout(
      () => finish(new BrowserError('browser_timeout', `${method} timed out.`)),
      remainingMs()
    )
    pending.set(id, finish)
    socket.send(JSON.stringify({ id, method, params, sessionId }), (error) => {
      if (error) {
        finish(error)
      }
    })
    return promise
  }
  try {
    signal?.addEventListener('abort', disconnected, { once: true })
    await ready.promise
    const { sessionId } = Attached.parse(
      await request('Target.attachToTarget', { targetId: tab.targetId, flatten: true })
    )
    signal?.throwIfAborted()
    return await run((method, params) => request(method, params, sessionId), tab)
  } finally {
    signal?.removeEventListener('abort', disconnected)
    socket.close()
  }
}
