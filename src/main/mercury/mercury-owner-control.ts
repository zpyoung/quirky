// Mercury's private per-profile control socket: one newline-delimited JSON request per connection.
// A socket is trusted only when it, and any pointer naming it, is ours and private. A launched
// owner's socket is pinned by file identity, so keyed calls never follow a changed pointer or a
// replaced socket.

import type { Stats } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import { connect, type Socket } from 'node:net'
import { dirname, isAbsolute, join } from 'node:path'

const CONTROL_TIMEOUT_MS = 3_000
const MAX_REPLY_BYTES = 512 * 1024
const MAX_POINTER_BYTES = 8_192
/** Refusals the fork sends that are safe to name in diagnostics; anything else reads `refused`. */
const KNOWN_REFUSALS = new Set([
  'host_key_required',
  'owner_identity_mismatch',
  'owner_draining',
  'too_many_tickets',
  'unknown_verb',
  'unsupported_purpose',
  'invalid drain parameters'
])

export class MercuryControlError extends Error {
  constructor(
    readonly verb: string,
    readonly reason: string
  ) {
    super(`Mercury refused ${verb}: ${reason}`)
  }
}

/** A control socket pinned by the identity of the file the owner bound. */
export type MercuryControlEndpoint = { path: string; dev: number; ino: number }

export type MercuryControlLookup =
  | { kind: 'absent' }
  | { kind: 'endpoint'; endpoint: MercuryControlEndpoint }
  /** Something is there that Quirky can't trust or can't read; it is never talked to. */
  | { kind: 'untrusted'; reason: string }

/** Finds the socket the owner of `dataDir` publishes: `gateway.sock`, or for a home too long to
 *  bind, the socket a private `gateway.sock.path` names. Only a definite absence is `absent`. */
export async function resolveMercuryControlEndpoint(
  dataDir: string
): Promise<MercuryControlLookup> {
  try {
    const direct = join(dataDir, 'gateway.sock')
    const directStat = await lstatIfPresent(direct)
    if (directStat) {
      return privateSocket(direct, directStat)
    }
    const pointer = join(dataDir, 'gateway.sock.path')
    const pointerStat = await lstatIfPresent(pointer)
    if (!pointerStat) {
      return { kind: 'absent' }
    }
    if (!pointerStat.isFile() || !ownedBy(pointerStat) || (pointerStat.mode & 0o022) !== 0) {
      return { kind: 'untrusted', reason: 'pointer is not a private file' }
    }
    if (pointerStat.size > MAX_POINTER_BYTES) {
      return { kind: 'untrusted', reason: 'pointer is too large' }
    }
    const target = (await readFile(pointer, 'utf8')).trim()
    if (!isAbsolute(target)) {
      return { kind: 'untrusted', reason: 'pointer is not absolute' }
    }
    const folderStat = await lstatIfPresent(dirname(target))
    const targetStat = await lstatIfPresent(target)
    if (!folderStat || !targetStat) {
      // a pointer left by an owner that has exited
      return { kind: 'absent' }
    }
    // the owner creates this folder with its default mode; what matters is that no one else can
    // replace the private socket inside it
    if (!folderStat.isDirectory() || !ownedBy(folderStat) || (folderStat.mode & 0o022) !== 0) {
      return { kind: 'untrusted', reason: 'socket folder is writable by others' }
    }
    return privateSocket(target, targetStat)
  } catch {
    return { kind: 'untrusted', reason: 'control files could not be read' }
  }
}

/** One unkeyed call to whatever owner `dataDir` publishes; null when none does. It never carries
 *  the host key: keyed calls go only to a pinned endpoint through `mercuryControlCallAt`. */
export async function mercuryControlCall(
  dataDir: string,
  verb: string,
  params: Record<string, unknown>
): Promise<Record<string, unknown> | null> {
  const lookup = await resolveMercuryControlEndpoint(dataDir)
  if (lookup.kind === 'absent') {
    return null
  }
  if (lookup.kind === 'untrusted') {
    throw new MercuryControlError(verb, 'untrusted control endpoint')
  }
  return mercuryControlCallAt(lookup.endpoint, verb, params)
}

/** One call to a pinned endpoint, refused before connecting when the socket file there is no
 *  longer the one pinned. Null when nothing listens. */
export async function mercuryControlCallAt(
  endpoint: MercuryControlEndpoint,
  verb: string,
  params: Record<string, unknown>,
  hostKey?: string
): Promise<Record<string, unknown> | null> {
  const current = await lstatIfPresent(endpoint.path).catch(() => {
    throw new MercuryControlError(verb, 'control endpoint unreadable')
  })
  if (!current) {
    return null
  }
  if (!current.isSocket() || current.dev !== endpoint.dev || current.ino !== endpoint.ino) {
    throw new MercuryControlError(verb, 'control endpoint replaced')
  }
  const request = JSON.stringify({
    protocol: 1,
    id: 1,
    verb,
    params: hostKey === undefined ? params : { ...params, host_key: hostKey }
  })
  const line = await exchange(endpoint.path, `${request}\n`, CONTROL_TIMEOUT_MS, verb)
  if (line === null) {
    return null
  }
  const reply: unknown = parseJson(line)
  if (!isRecord(reply) || reply.protocol !== 1 || reply.id !== 1) {
    throw new MercuryControlError(verb, 'invalid control reply')
  }
  if (reply.ok !== true) {
    const reason =
      typeof reply.error === 'string' && KNOWN_REFUSALS.has(reply.error) ? reply.error : 'refused'
    throw new MercuryControlError(verb, reason)
  }
  if (!isRecord(reply.result)) {
    throw new MercuryControlError(verb, 'invalid control result')
  }
  return reply.result
}

function privateSocket(path: string, stat: Stats): MercuryControlLookup {
  if (!stat.isSocket() || !ownedBy(stat) || (stat.mode & 0o077) !== 0) {
    return { kind: 'untrusted', reason: 'control socket is not a private socket' }
  }
  return { kind: 'endpoint', endpoint: { path, dev: stat.dev, ino: stat.ino } }
}

function ownedBy(stat: Stats): boolean {
  return stat.uid === process.getuid?.()
}

/** The file's own status, or null only when it definitely does not exist. */
async function lstatIfPresent(path: string): Promise<Stats | null> {
  try {
    return await lstat(path)
  } catch (error) {
    if (isErrno(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return null
    }
    throw error
  }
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

function isErrno(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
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
