import { readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ChatReleaseFailureReason,
  ChatReleaseRef,
  ChatReleaseState
} from '../../shared/chat-plugin/chat-release-status'
import { AtomicSnapshotWriter } from '../persistence/atomic-snapshot-writer'

const MAX_FAILED_RELEASES = 20
const FAILURE_REASONS: readonly ChatReleaseFailureReason[] = [
  'render-error',
  'load-error',
  'incompatible-host',
  'renderer-gone',
  'unresponsive',
  'confirm-timeout',
  'interrupted',
  'missing-files'
]

export function emptyChatReleaseState(): ChatReleaseState {
  return {
    schema: 1,
    active: null,
    previous: null,
    candidate: null,
    trial: null,
    failed: [],
    lastFailure: null,
    avatarOverride: null
  }
}

/** The release every slot renders: the open trial, else the active release. Null means bundled. */
export function effectiveChatRelease(state: ChatReleaseState): ChatReleaseRef | null {
  return state.trial?.release ?? state.active
}

/** Release ids whose files the store must keep. */
export function retainedChatReleaseIds(state: ChatReleaseState): Set<string> {
  const refs = [
    state.active,
    state.previous,
    state.candidate,
    state.trial?.release,
    state.trial?.fallback,
    state.avatarOverride
  ]
  return new Set(refs.flatMap((ref) => (ref ? [ref.releaseId] : [])))
}

/** The effective release (null = bundled) the service fell back to after a failure, until it changes. */
export type ChatReleaseFallbackMark = { releaseId: string | null } | null

/**
 * Tracks whether the effective release is a healthy fallback left by an earlier failure, so window
 * recovery reloads onto it instead of failing it. `prev` is null when seeding from loaded state.
 */
export function trackChatReleaseFallback(
  prev: ChatReleaseState | null,
  next: ChatReleaseState,
  current: ChatReleaseFallbackMark
): ChatReleaseFallbackMark {
  const after = effectiveChatRelease(next)?.releaseId ?? null
  const failed = next.lastFailure
  if (!prev) {
    return failed && failed.release.releaseId !== after ? { releaseId: after } : null
  }
  const before = effectiveChatRelease(prev)?.releaseId ?? null
  if (
    failed &&
    failed !== prev.lastFailure &&
    failed.release.releaseId === before &&
    after !== before
  ) {
    return { releaseId: after }
  }
  return after === before ? current : null
}

/** `previous` while it is still eligible, else the bundled release if anything non-bundled is live. */
export function chatReleaseRollbackTarget(
  state: ChatReleaseState
): ChatReleaseRef | 'bundled' | null {
  if (state.previous && !state.failed.includes(state.previous.releaseId)) {
    return state.previous
  }
  return state.active || state.trial ? 'bundled' : null
}

function appendFailed(failed: readonly string[], releaseId: string): string[] {
  return [...failed.filter((id) => id !== releaseId), releaseId].slice(-MAX_FAILED_RELEASES)
}

function isSameRelease(ref: ChatReleaseRef | null, releaseId: string): boolean {
  return ref?.releaseId === releaseId
}

export function offerCandidate(state: ChatReleaseState, ref: ChatReleaseRef): ChatReleaseState {
  const { releaseId } = ref
  if (
    state.failed.includes(releaseId) ||
    isSameRelease(state.active, releaseId) ||
    isSameRelease(state.previous, releaseId) ||
    isSameRelease(state.trial?.release ?? null, releaseId)
  ) {
    return state
  }
  return { ...state, candidate: ref }
}

export function beginTrial(
  state: ChatReleaseState,
  ref: ChatReleaseRef,
  startedAt: string = new Date().toISOString()
): ChatReleaseState {
  if (state.trial || state.failed.includes(ref.releaseId)) {
    return state
  }
  const target = [state.candidate, state.previous].find((known) =>
    isSameRelease(known, ref.releaseId)
  )
  if (!target) {
    return state
  }
  return { ...state, trial: { release: target, fallback: state.active, startedAt } }
}

export function confirmTrial(state: ChatReleaseState, releaseId: string): ChatReleaseState {
  const { trial } = state
  if (!trial || trial.release.releaseId !== releaseId) {
    return state
  }
  return {
    ...state,
    previous: trial.fallback,
    active: trial.release,
    candidate: isSameRelease(state.candidate, releaseId) ? null : state.candidate,
    trial: null
  }
}

export function failTrial(
  state: ChatReleaseState,
  releaseId: string,
  reason: ChatReleaseFailureReason,
  at: string = new Date().toISOString()
): ChatReleaseState {
  const { trial } = state
  if (!trial || trial.release.releaseId !== releaseId) {
    return state
  }
  return {
    ...state,
    failed: appendFailed(state.failed, releaseId),
    active: trial.fallback,
    candidate: isSameRelease(state.candidate, releaseId) ? null : state.candidate,
    previous: isSameRelease(state.previous, releaseId) ? null : state.previous,
    trial: null,
    lastFailure: { release: trial.release, reason, at }
  }
}

export function failActive(
  state: ChatReleaseState,
  releaseId: string,
  reason: ChatReleaseFailureReason,
  at: string = new Date().toISOString()
): ChatReleaseState {
  const { active } = state
  if (!active || active.releaseId !== releaseId) {
    return state
  }
  const failed = appendFailed(state.failed, releaseId)
  const nextActive =
    state.previous && !failed.includes(state.previous.releaseId) ? state.previous : null
  // an open trial must not fall back onto the release that just failed
  const trial =
    state.trial && isSameRelease(state.trial.fallback, releaseId)
      ? { ...state.trial, fallback: nextActive }
      : state.trial
  return {
    ...state,
    failed,
    active: nextActive,
    previous: null,
    trial,
    lastFailure: { release: active, reason, at }
  }
}

/** Records a candidate that cannot run on this host, without opening a trial. */
export function rejectCandidate(
  state: ChatReleaseState,
  releaseId: string,
  reason: ChatReleaseFailureReason,
  at: string = new Date().toISOString()
): ChatReleaseState {
  const { candidate } = state
  if (
    !candidate ||
    candidate.releaseId !== releaseId ||
    isSameRelease(state.active, releaseId) ||
    isSameRelease(state.trial?.release ?? null, releaseId)
  ) {
    return state
  }
  return {
    ...state,
    failed: appendFailed(state.failed, releaseId),
    candidate: null,
    lastFailure: { release: candidate, reason, at }
  }
}

export function rollBackToBundled(state: ChatReleaseState): ChatReleaseState {
  return { ...state, previous: state.active, active: null, trial: null }
}

export function recoverAtStartup(
  state: ChatReleaseState,
  at: string = new Date().toISOString()
): ChatReleaseState {
  return state.trial ? failTrial(state, state.trial.release.releaseId, 'interrupted', at) : state
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readRef(value: unknown): ChatReleaseRef | null | undefined {
  if (value === null) {
    return null
  }
  if (
    isRecord(value) &&
    typeof value.releaseId === 'string' &&
    value.releaseId.length > 0 &&
    typeof value.version === 'string' &&
    value.version.length > 0
  ) {
    return { releaseId: value.releaseId, version: value.version }
  }
  return undefined
}

function readTrial(value: unknown): ChatReleaseState['trial'] | undefined {
  if (value === null) {
    return null
  }
  if (!isRecord(value) || typeof value.startedAt !== 'string') {
    return undefined
  }
  const release = readRef(value.release)
  const fallback = readRef(value.fallback)
  if (!release || fallback === undefined) {
    return undefined
  }
  return { release, fallback, startedAt: value.startedAt }
}

function readLastFailure(value: unknown): ChatReleaseState['lastFailure'] | undefined {
  if (value === null) {
    return null
  }
  if (!isRecord(value) || typeof value.at !== 'string') {
    return undefined
  }
  const release = readRef(value.release)
  const reason = FAILURE_REASONS.find((known) => known === value.reason)
  return release && reason ? { release, reason, at: value.at } : undefined
}

/** Returns null for anything that is not a well-formed v1 state, so callers can reset instead of crash. */
export function parseChatReleaseState(value: unknown): ChatReleaseState | null {
  if (!isRecord(value) || value.schema !== 1) {
    return null
  }
  const active = readRef(value.active)
  const previous = readRef(value.previous)
  const candidate = readRef(value.candidate)
  const trial = readTrial(value.trial)
  const lastFailure = readLastFailure(value.lastFailure)
  const avatarOverride = readRef(value.avatarOverride)
  if (
    active === undefined ||
    previous === undefined ||
    candidate === undefined ||
    trial === undefined ||
    lastFailure === undefined ||
    avatarOverride === undefined ||
    !Array.isArray(value.failed) ||
    !value.failed.every((id): id is string => typeof id === 'string')
  ) {
    return null
  }
  return {
    schema: 1,
    active,
    previous,
    candidate,
    trial,
    failed: value.failed.slice(-MAX_FAILED_RELEASES),
    lastFailure,
    avatarOverride
  }
}

export function chatReleaseStatePath(root: string): string {
  return join(root, 'state.json')
}

/**
 * Reads `<root>/state.json`. A missing file is the empty state; an unreadable or invalid one is
 * renamed to `state.json.corrupt-<timestamp>` and also loads as the empty state.
 */
export async function loadChatReleaseState(
  root: string,
  now: () => number = Date.now
): Promise<ChatReleaseState> {
  const path = chatReleaseStatePath(root)
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') {
      return emptyChatReleaseState()
    }
    await quarantineStateFile(path, now)
    return emptyChatReleaseState()
  }
  let parsed: ChatReleaseState | null = null
  try {
    parsed = parseChatReleaseState(JSON.parse(text))
  } catch {
    parsed = null
  }
  if (parsed) {
    return parsed
  }
  await quarantineStateFile(path, now)
  return emptyChatReleaseState()
}

async function quarantineStateFile(path: string, now: () => number): Promise<void> {
  await rename(path, `${path}.corrupt-${now()}`).catch(() => {})
}

export function createChatReleaseStateWriter(root: string): AtomicSnapshotWriter {
  return new AtomicSnapshotWriter(() => chatReleaseStatePath(root), {
    fileMode: 0o600
  })
}

export function saveChatReleaseState(
  writer: AtomicSnapshotWriter,
  state: ChatReleaseState
): Promise<void> {
  return writer.write(() => `${JSON.stringify(state, null, 2)}\n`)
}
