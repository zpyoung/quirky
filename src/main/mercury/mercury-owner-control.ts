// Mercury's private per-profile control socket: one newline-delimited JSON request per connection.
// The host key travels only inside a request on this owner-only socket, never in argv, env or logs.

import { lstat, readFile } from 'node:fs/promises'
import { connect, type Socket } from 'node:net'
import { isAbsolute, join } from 'node:path'

const CONTROL_TIMEOUT_MS = 3_000
const MAX_REPLY_BYTES = 512 * 1024
const MAX_POINTER_BYTES = 8_192

export class MercuryControlError extends Error {
  constructor(
    readonly verb: string,
    readonly reason: string
  ) {
    super(`Mercury refused ${verb}: ${reason}`)
  }
}

/** The socket path the owner of `dataDir` listens on; long homes publish a pointer file instead. */
export async function mercuryControlSocketPath(dataDir: string): Promise<string | null> {
  const direct = join(dataDir, 'gateway.sock')
  const directStat = await lstat(direct).catch(() => null)
  if (directStat?.isSocket()) {
    return direct
  }
  const pointer = join(dataDir, 'gateway.sock.path')
  const pointerStat = await lstat(pointer).catch(() => null)
  if (!pointerStat?.isFile() || pointerStat.size > MAX_POINTER_BYTES) {
    return null
  }
  const target = (await readFile(pointer, 'utf8')).trim()
  const targetStat = isAbsolute(target) ? await lstat(target).catch(() => null) : null
  return targetStat?.isSocket() ? target : null
}

/** One control call; null when no owner listens. `hostKey`, when given, is added to the params. */
export async function mercuryControlCall(
  dataDir: string,
  verb: string,
  params: Record<string, unknown>,
  hostKey?: string,
  timeoutMs = CONTROL_TIMEOUT_MS
): Promise<Record<string, unknown> | null> {
  const path = await mercuryControlSocketPath(dataDir)
  if (!path) {
    return null
  }
  const request = JSON.stringify({
    protocol: 1,
    id: 1,
    verb,
    params: hostKey === undefined ? params : { ...params, host_key: hostKey }
  })
  const line = await exchange(path, `${request}\n`, timeoutMs, verb)
  if (line === null) {
    return null
  }
  const reply: unknown = parseJson(line)
  if (!isRecord(reply) || reply.protocol !== 1 || reply.id !== 1) {
    throw new MercuryControlError(verb, 'invalid control reply')
  }
  if (reply.ok !== true) {
    throw new MercuryControlError(verb, typeof reply.error === 'string' ? reply.error : 'refused')
  }
  if (!isRecord(reply.result)) {
    throw new MercuryControlError(verb, 'invalid control result')
  }
  return reply.result
}

function exchange(
  path: string,
  request: string,
  timeoutMs: number,
  verb: string
): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let socket: Socket
    let buffer = ''
    let settled = false
    const finish = (error: Error | null, value: string | null = null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (error) {
        reject(error)
      } else {
        resolve(value)
      }
    }
    const timer = setTimeout(
      () => finish(new MercuryControlError(verb, 'control deadline exceeded')),
      timeoutMs
    )
    socket = connect(path)
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write(request))
    socket.on('error', (error: NodeJS.ErrnoException) =>
      error.code === 'ENOENT' || error.code === 'ECONNREFUSED'
        ? finish(null, null)
        : finish(new MercuryControlError(verb, error.code ?? 'socket error'))
    )
    socket.on('data', (chunk: string) => {
      buffer += chunk
      const newline = buffer.indexOf('\n')
      if (newline !== -1) {
        finish(null, buffer.slice(0, newline))
      } else if (buffer.length > MAX_REPLY_BYTES) {
        finish(new MercuryControlError(verb, 'control reply too large'))
      }
    })
    // a draining owner may close without answering
    socket.on('end', () => finish(new MercuryControlError(verb, 'closed without a reply')))
  })
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
