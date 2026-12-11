import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { lockSync } from 'proper-lockfile'
import { z } from 'zod'
import { readNodeFileSyncWithinLimit } from './node-bounded-file-reader'
import { writeDurableSecureJsonFile, writeSecureFile } from './secure-file'
import type { PairedE2EEV2LatchStore } from './paired-e2ee-framing-policy'
import {
  emptyE2EEV2LatchState,
  failClosedE2EEV2LatchState,
  isE2EEV2HostKey,
  isE2EEV2HostLatched,
  latchE2EEV2Host,
  releaseE2EEV2Host,
  type E2EEV2LatchState
} from './paired-e2ee-v2-latch-state'

export type NodeE2EEV2HostLatchStore = PairedE2EEV2LatchStore & {
  beginLegacyStatusCheck: (hostPublicKeyB64: string) => LegacyStatusCheck | null
}

type LegacyStatusCheck = {
  isCurrent: () => boolean
  release: () => boolean
}

export const REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME = 'remote-runtime-e2ee-v2-hosts.json'
// Why no host cap: evicting a latch would let that host fall back to legacy. A file past this
// limit is unreadable, which fails closed like any other unreadable list.
const MAX_FILE_BYTES = 1024 * 1024

const hostKeys = z.array(z.custom<string>(isE2EEV2HostKey))
const legacyList = z
  .strictObject({
    version: z.literal(1),
    hosts: hostKeys,
    failClosed: z.literal(true).optional(),
    released: hostKeys.optional()
  })
  .refine(({ failClosed, released }) => !!failClosed === !!released)
const scopeReceipt = z
  .strictObject({
    version: z.literal(2),
    revision: z.uuid(),
    hosts: hostKeys,
    failClosed: z.boolean(),
    released: hostKeys,
    held: z.boolean()
  })
  .refine(({ failClosed, released, held }) =>
    held ? failClosed && released.length === 0 : failClosed || released.length === 0
  )
const receiptFile = z.union([scopeReceipt, legacyList])
const utf8 = new TextDecoder('utf-8', { fatal: true })

type LatchFile<T> =
  | { kind: 'absent' }
  | { kind: 'invalid'; bytes?: Buffer }
  | { kind: 'present'; data: T }

type Scope = {
  state: E2EEV2LatchState
  revision: string | null
  held: boolean
}

type ScopeSnapshot = Scope & {
  needsReceipt: boolean
  backupPrimary: Buffer | undefined
  writable: boolean
}

let configured: { userDataPath: string | null; store: NodeE2EEV2HostLatchStore } | null = null

/** Persist v2-capable hosts in this profile; the desktop app and the CLI share it. */
export function configureRemoteRuntimeE2EEV2HostLatch(userDataPath: string | null): void {
  if (configured?.userDataPath === userDataPath) {
    return
  }
  configured = {
    userDataPath,
    store: createNodeE2EEV2HostLatchStore(
      userDataPath ? join(userDataPath, REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME) : null
    )
  }
}

/** Unconfigured processes (tests, tools) keep the latch in memory. */
export function remoteRuntimeE2EEV2HostLatchStore(): NodeE2EEV2HostLatchStore {
  configured ??= { userDataPath: null, store: createNodeE2EEV2HostLatchStore(null) }
  return configured.store
}

/**
 * Hosts (by pinned public key) this profile has authenticated with E2EE v2. Shared by the desktop
 * app and the CLI through the profile directory; a null path keeps the latch in memory only.
 */
export function createNodeE2EEV2HostLatchStore(filePath: string | null): NodeE2EEV2HostLatchStore {
  if (!filePath) {
    const state = emptyE2EEV2LatchState()
    let revision = 0
    return {
      hydrate: async () => {},
      isLatched: (key) => isE2EEV2HostLatched(state, key),
      latch: (key) => {
        latchE2EEV2Host(state, key)
        revision++
      },
      beginLegacyStatusCheck: (key) => {
        if (!isE2EEV2HostLatched(state, key)) {
          return null
        }
        const startedAt = revision
        const isCurrent = (): boolean => startedAt === revision
        return {
          isCurrent,
          release: () => {
            if (!isCurrent() || !releaseE2EEV2Host(state, key)) {
              return false
            }
            revision++
            return true
          }
        }
      }
    }
  }

  const receiptPath = `${filePath}.fail-closed`
  const unsavedPins = new Set<string>()
  const reconcile = (): Scope => {
    const snapshot = readScope(filePath, receiptPath)
    if (!snapshot.needsReceipt) {
      return snapshot
    }
    return (
      withReceiptLock(receiptPath, () => reconcileScope(filePath, receiptPath)) ??
      holdScope(snapshot.state)
    )
  }
  const isCheckCurrent = (scope: Scope, key: string, revision: string): boolean =>
    !scope.held &&
    scope.revision === revision &&
    !unsavedPins.has(key) &&
    isE2EEV2HostLatched(scope.state, key)

  return {
    hydrate: async () => {
      reconcile()
    },
    isLatched: (key) => unsavedPins.has(key) || isE2EEV2HostLatched(reconcile().state, key),
    latch: (key) => {
      if (
        withReceiptLock(receiptPath, () => {
          const scope = reconcileScope(filePath, receiptPath)
          if (!scope.writable) {
            return false
          }
          if (latchE2EEV2Host(scope.state, key) || !scope.revision) {
            persistScope(filePath, receiptPath, scope)
          } else if (!scope.held) {
            // A new authenticated v2 answer supersedes an in-flight legacy status check.
            publishReceipt(receiptPath, scope, scope.revision)
          }
          return true
        })
      ) {
        unsavedPins.delete(key)
      } else {
        unsavedPins.add(key)
      }
    },
    beginLegacyStatusCheck: (key) => {
      const scope = reconcile()
      const { revision } = scope
      if (!revision || !isCheckCurrent(scope, key, revision)) {
        return null
      }
      return {
        isCurrent: () => isCheckCurrent(reconcile(), key, revision),
        release: () =>
          withReceiptLock(receiptPath, () => {
            const scope = readScope(filePath, receiptPath)
            if (scope.needsReceipt || !isCheckCurrent(scope, key, revision)) {
              return false
            }
            releaseE2EEV2Host(scope.state, key)
            persistScope(filePath, receiptPath, scope)
            return true
          }) ?? false
      }
    }
  }
}

function withReceiptLock<T>(path: string, apply: () => T): T | undefined {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const unlock = lockSync(path, { realpath: false })
    try {
      return apply()
    } finally {
      unlock()
    }
  } catch (error) {
    console.warn('[remote-runtime] Could not publish the E2EE v2 host scope:', error)
    return undefined
  }
}

function persistScope(filePath: string, receiptPath: string, scope: Scope): void {
  // A crash on either side of the legacy projection leaves a receipt that grants no exceptions.
  const pending = publishReceipt(receiptPath, holdScope(scope.state), scope.revision)
  if (!writeDurableSecureJsonFile(filePath, { version: 1, hosts: [...scope.state.hosts] })) {
    throw new Error('Could not restrict the E2EE v2 host list')
  }
  if (!scope.held) {
    publishReceipt(receiptPath, scope, pending)
  }
}

function publishReceipt(path: string, scope: Scope, expectedRevision = scope.revision): string {
  const revision = randomUUID()
  const published = writeDurableSecureJsonFile(
    path,
    {
      version: 2,
      revision,
      hosts: [...scope.state.hosts],
      failClosed: scope.state.failClosed,
      released: [...scope.state.released],
      held: scope.held
    },
    expectedRevision
      ? {
          shouldPublish: () => {
            const latest = readLatchFile(path, scopeReceipt)
            return latest.kind === 'present' && latest.data.revision === expectedRevision
          }
        }
      : undefined
  )
  if (!published) {
    throw new Error('Could not publish a restricted, current E2EE v2 host scope receipt')
  }
  return revision
}

function holdScope(state: E2EEV2LatchState): Scope {
  const held = failClosedE2EEV2LatchState()
  held.hosts = state.hosts
  return { state: held, revision: null, held: true }
}

function reconcileScope(filePath: string, receiptPath: string): ScopeSnapshot {
  const scope = readScope(filePath, receiptPath)
  if (scope.needsReceipt) {
    scope.revision = publishReceipt(receiptPath, scope)
    if (scope.backupPrimary) {
      // An older writer does not take this lock. Back up the exact bytes without moving its file.
      writeSecureFile(
        `${filePath}.unreadable-${scope.revision}`,
        scope.backupPrimary.toString('base64'),
        { durable: true }
      )
    }
  }
  return scope
}

function readScope(filePath: string, receiptPath: string): ScopeSnapshot {
  const primary = readLatchFile(filePath, legacyList)
  const receipt = readLatchFile(receiptPath, receiptFile)
  const data = receipt.kind === 'present' ? receipt.data : null
  const visible = primary.kind === 'present' ? primary.data : null
  const state = emptyE2EEV2LatchState()
  for (const key of data?.hosts ?? []) {
    latchE2EEV2Host(state, key)
  }
  for (const key of data?.released ?? []) {
    if (!state.hosts.has(key)) {
      state.released.add(key)
    }
  }
  const revision = data?.version === 2 ? data.revision : null
  state.failClosed = data?.failClosed === true
  // V1 did not distinguish a committed release from a crash after writing only the sidecar.
  const unconfirmedLegacyScope = visible?.released
    ? !state.failClosed ||
      visible.released.some((key) => !state.released.has(key)) ||
      new Set(visible.released).size !== state.released.size
    : data?.version === 1 && state.released.size > 0
  const held =
    (data?.version === 2 && data.held) ||
    receipt.kind === 'invalid' ||
    primary.kind === 'invalid' ||
    (primary.kind === 'absent' && data !== null) ||
    unconfirmedLegacyScope

  let added = false
  for (const key of visible?.hosts ?? []) {
    added = latchE2EEV2Host(state, key) || added
  }

  return {
    ...(held ? holdScope(state) : { state, held: false }),
    revision,
    needsReceipt:
      receipt.kind !== 'invalid' &&
      (added ||
        (!revision && (data !== null || visible !== null || held)) ||
        (held && !(data?.version === 2 && data.held))),
    backupPrimary: primary.kind === 'invalid' ? primary.bytes : undefined,
    writable: receipt.kind !== 'invalid' && primary.kind !== 'invalid'
  }
}

function readLatchFile<T>(path: string, schema: z.ZodType<T>): LatchFile<T> {
  let bytes: Buffer
  try {
    const entry = lstatSync(path, { throwIfNoEntry: false })
    if (!entry) {
      return { kind: 'absent' }
    }
    if (
      !entry.isFile() ||
      entry.uid !== process.getuid?.() ||
      entry.nlink !== 1 ||
      (entry.mode & 0o022) !== 0
    ) {
      return { kind: 'invalid' }
    }
    const { buffer, stats } = readNodeFileSyncWithinLimit(path, MAX_FILE_BYTES, {
      regularFileOnly: true
    })
    if (
      stats.dev !== entry.dev ||
      stats.ino !== entry.ino ||
      stats.uid !== entry.uid ||
      stats.nlink !== 1 ||
      (stats.mode & 0o022) !== 0
    ) {
      return { kind: 'invalid' }
    }
    bytes = buffer
  } catch {
    return { kind: 'invalid' }
  }
  try {
    const result = schema.safeParse(JSON.parse(utf8.decode(bytes)))
    return result.success ? { kind: 'present', data: result.data } : { kind: 'invalid', bytes }
  } catch {
    return { kind: 'invalid', bytes }
  }
}
