import { createServer, connect } from 'node:net'
import { runProcess } from '@quirky/process-host'

export const SERVICE_READY_CAP_MS = 30_000
export const SERVICE_HEALTH_INTERVAL_MS = 30_000
export const SERVICE_HEALTH_TIMEOUT_MS = 5_000
export const SERVICE_HEALTH_MAX_FAILURES = 3
const MAX_READY_POLL_MS = 250
const LSOF_PATH = '/usr/sbin/lsof'

export type ServiceEndpoint = { port: number; token: string }

/** Headers the host sets on every request it makes to a service, so the service can reject others. */
export function serviceRequestHeaders(endpoint: ServiceEndpoint): Record<string, string> {
  return { Host: `127.0.0.1:${endpoint.port}`, 'X-Quirky-Service-Token': endpoint.token }
}

/** True when the health path answers 2xx within the timeout. */
export async function probeServiceHealth(
  endpoint: ServiceEndpoint,
  path: string,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(`http://127.0.0.1:${endpoint.port}${path}`, {
      headers: serviceRequestHeaders(endpoint),
      redirect: 'manual',
      signal: controller.signal
    })
    await response.body?.cancel().catch(() => undefined)
    return response.status >= 200 && response.status < 300
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

function probeTcp(port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' })
    const finish = (ok: boolean): void => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

export type ReadyResult = 'ready' | 'timeout' | 'aborted'

/**
 * Waits for a freshly started service: health 2xx when it declares a path, else a TCP connect
 * when it has a port, else ready at once.
 */
export async function waitForServiceReady(input: {
  endpoint: ServiceEndpoint | null
  healthPath?: string
  signal: AbortSignal
  capMs?: number
  fetchImpl?: typeof fetch
}): Promise<ReadyResult> {
  const { endpoint, healthPath, signal } = input
  if (!endpoint) {
    return signal.aborted ? 'aborted' : 'ready'
  }
  const deadline = Date.now() + (input.capMs ?? SERVICE_READY_CAP_MS)
  let interval = 25
  while (!signal.aborted) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      return 'timeout'
    }
    const probeTimeoutMs = Math.min(SERVICE_HEALTH_TIMEOUT_MS, remaining)
    const ok = healthPath
      ? await probeServiceHealth(endpoint, healthPath, probeTimeoutMs, input.fetchImpl)
      : await probeTcp(endpoint.port, probeTimeoutMs)
    if (signal.aborted) {
      break
    }
    if (ok && Date.now() <= deadline) {
      return 'ready'
    }
    if (Date.now() >= deadline) {
      return 'timeout'
    }
    await new Promise<void>((resolve) => {
      function finish() {
        clearTimeout(timer)
        signal.removeEventListener('abort', finish)
        resolve()
      }
      const timer = setTimeout(finish, Math.min(interval, deadline - Date.now()))
      signal.addEventListener('abort', finish, { once: true })
    })
    interval = Math.min(interval * 2, MAX_READY_POLL_MS)
  }
  return 'aborted'
}

/** Polls health on an interval; calls `onUnhealthy` once after consecutive failures. Returns stop. */
export function startServiceHealthPoll(input: {
  probe: () => Promise<boolean>
  onUnhealthy: () => void
  intervalMs?: number
  maxFailures?: number
}): () => void {
  const maxFailures = input.maxFailures ?? SERVICE_HEALTH_MAX_FAILURES
  let failures = 0
  let stopped = false
  const timer = setInterval(() => {
    void input.probe().then((ok) => {
      if (stopped) {
        return
      }
      failures = ok ? 0 : failures + 1
      if (failures >= maxFailures) {
        stopped = true
        clearInterval(timer)
        input.onUnhealthy()
      }
    })
  }, input.intervalMs ?? SERVICE_HEALTH_INTERVAL_MS)
  timer.unref()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}

/** Reserves a currently free loopback port for an `auto` service. */
export function allocateFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : null
      server.close(() => (port === null ? reject(new Error('no port allocated')) : resolve(port)))
    })
  })
}

/** The process listening on a fixed port, or null when it is free. */
export async function findPortListener(
  port: number
): Promise<{ pid: number; command: string } | null> {
  const result = await runProcess({
    program: LSOF_PATH,
    args: ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'],
    timeoutMs: 5_000,
    maxOutputBytes: 64 * 1024
  }).catch(() => null)
  if (!result || result.code !== 0) {
    return null
  }
  let pid: number | null = null
  let command: string | null = null
  for (const line of result.stdout.split('\n')) {
    if (line.startsWith('p') && pid === null) {
      pid = Number(line.slice(1))
    } else if (line.startsWith('c') && command === null) {
      command = line.slice(1)
    }
  }
  return pid !== null && Number.isSafeInteger(pid) ? { pid, command: command ?? 'unknown' } : null
}
