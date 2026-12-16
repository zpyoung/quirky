import { readFile, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { CHAT_RELEASE_ENVELOPE_MAX_BYTES } from '../../shared/chat-plugin/chat-release-manifest'
import type { ChatReleaseRef, ChatReleaseState } from '../../shared/chat-plugin/chat-release-status'
import { readStoredRelease } from './chat-release-store'
import { failActive, recoverAtStartup } from './chat-release-state'

export type ChatReleaseStartupEvent =
  | { kind: 'trial-interrupted'; release: ChatReleaseRef }
  | { kind: 'active-missing-files'; release: ChatReleaseRef }
  | { kind: 'previous-dropped'; release: ChatReleaseRef }
  | { kind: 'candidate-dropped'; release: ChatReleaseRef }
  | { kind: 'avatar-override-dropped'; release: ChatReleaseRef }

/**
 * Brings a loaded state to one the app can start from: an interrupted trial fails, an active release
 * that no longer re-hashes fails as `missing-files`, and a missing previous release, candidate or
 * Avatar override is dropped, so the rollback target falls back to bundled. Needs no renderer, so it runs before the first status is served.
 */
export async function recoverChatReleaseAtStartup(
  loaded: ChatReleaseState,
  root: string
): Promise<{ state: ChatReleaseState; events: ChatReleaseStartupEvent[] }> {
  const events: ChatReleaseStartupEvent[] = []
  let state = loaded
  if (state.trial) {
    events.push({ kind: 'trial-interrupted', release: state.trial.release })
    state = recoverAtStartup(state)
  }
  // failActive falls back to `previous`, which may be missing too, so check each new active release
  while (state.active && !(await readStoredRelease(root, state.active.releaseId))) {
    events.push({ kind: 'active-missing-files', release: state.active })
    state = failActive(state, state.active.releaseId, 'missing-files')
  }
  if (state.previous && !(await readStoredRelease(root, state.previous.releaseId))) {
    events.push({ kind: 'previous-dropped', release: state.previous })
    state = { ...state, previous: null }
  }
  if (state.candidate && !(await readStoredRelease(root, state.candidate.releaseId))) {
    events.push({ kind: 'candidate-dropped', release: state.candidate })
    state = { ...state, candidate: null }
  }
  if (state.avatarOverride && !(await readStoredRelease(root, state.avatarOverride.releaseId))) {
    events.push({ kind: 'avatar-override-dropped', release: state.avatarOverride })
    state = { ...state, avatarOverride: null }
  }
  return { state, events }
}

export type RendererHangWatch = {
  unresponsive(): void
  responsive(): void
  dispose(): void
}

/** Calls `onHung` once when the renderer stays unresponsive for `thresholdMs` without recovering. */
export function createRendererHangWatch(options: {
  thresholdMs: number
  onHung: () => void
}): RendererHangWatch {
  let timer: ReturnType<typeof setTimeout> | null = null
  const clear = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  return {
    unresponsive: () => {
      if (timer) {
        return
      }
      timer = setTimeout(() => {
        timer = null
        options.onHung()
      }, options.thresholdMs)
      timer.unref?.()
    },
    responsive: clear,
    dispose: clear
  }
}

export type ChatReleaseTrialWatchdog = RendererHangWatch & {
  /** Starts the confirm deadline for a trial; a newer trial replaces it. */
  arm(releaseId: string): void
  disarm(): void
}

/**
 * Times out the two ways a trial can stall without the renderer's help: no confirmation within
 * `confirmTimeoutMs`, or the renderer staying unresponsive for `hangMs`.
 */
export function createTrialWatchdog(options: {
  confirmTimeoutMs: number
  hangMs: number
  onConfirmTimeout: (releaseId: string) => void
  onHung: () => void
}): ChatReleaseTrialWatchdog {
  let deadline: ReturnType<typeof setTimeout> | null = null
  const hang = createRendererHangWatch({ thresholdMs: options.hangMs, onHung: options.onHung })
  const disarm = (): void => {
    if (deadline) {
      clearTimeout(deadline)
      deadline = null
    }
  }
  return {
    ...hang,
    arm: (releaseId) => {
      disarm()
      deadline = setTimeout(() => {
        deadline = null
        options.onConfirmTimeout(releaseId)
      }, options.confirmTimeoutMs)
      deadline.unref?.()
    },
    disarm,
    dispose: () => {
      disarm()
      hang.dispose()
    }
  }
}

export type ChatReleaseRecoveryWindow = {
  on(event: 'unresponsive' | 'responsive', listener: () => void): unknown
  removeListener(event: 'unresponsive' | 'responsive', listener: () => void): unknown
  isDestroyed(): boolean
}

export type ChatReleaseWindowRecoveryTarget = {
  onRendererUnresponsive(): void
  onRendererResponsive(): void
  setWindowReloader(reload: (() => void) | null): void
}

/**
 * Feeds the main window's hang signals to the release service and gives it the reload it uses after
 * a failed trial. Returns a disposer that detaches both.
 */
export function installChatReleaseWindowRecovery(options: {
  service: ChatReleaseWindowRecoveryTarget
  window: ChatReleaseRecoveryWindow
  reload: () => void
}): () => void {
  const { service, window, reload } = options
  const onUnresponsive = (): void => service.onRendererUnresponsive()
  const onResponsive = (): void => service.onRendererResponsive()
  const reloadIfAlive = (): void => {
    if (!window.isDestroyed()) {
      reload()
    }
  }
  window.on('unresponsive', onUnresponsive)
  window.on('responsive', onResponsive)
  service.setWindowReloader(reloadIfAlive)
  return () => {
    window.removeListener('unresponsive', onUnresponsive)
    window.removeListener('responsive', onResponsive)
    service.onRendererResponsive()
    service.setWindowReloader(null)
  }
}

const FEED_URL_ENV = 'QUIRKY_CHAT_RELEASE_FEED_URL'
const FEED_MAX_BYTES = 64 * 1024
const FETCH_TIMEOUT_MS = 30_000

/** A failure reading a feed or envelope whose message is safe to show the user. */
export class ChatReleaseSourceError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ChatReleaseSourceError'
  }
}

export type ChatReleaseRemoteFetch = (
  url: string,
  init: { signal: AbortSignal }
) => Promise<Response>

/** The configured update feed, or null when it is unset or not an https or file URL. */
export function chatReleaseFeedUrl(env: NodeJS.ProcessEnv): URL | null {
  const raw = env[FEED_URL_ENV]
  if (!raw) {
    return null
  }
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' || url.protocol === 'file:' ? url : null
  } catch {
    return null
  }
}

async function readJsonFile(path: string, maxBytes: number, label: string): Promise<unknown> {
  const info = await stat(path)
  if (!info.isFile()) {
    throw new ChatReleaseSourceError('Path is not a file')
  }
  if (info.size > maxBytes) {
    throw new ChatReleaseSourceError(`too-large: ${label} exceeds the size cap`)
  }
  return parseJson(await readFile(path), label)
}

/** Reads a local envelope after a size check, so an oversized file is never parsed. */
export function readChatReleaseEnvelopeFile(path: string): Promise<unknown> {
  return readJsonFile(path, CHAT_RELEASE_ENVELOPE_MAX_BYTES, 'Envelope')
}

function parseJson(bytes: Buffer, label: string): unknown {
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new ChatReleaseSourceError(`${label} is not valid JSON`)
  }
}

async function readBounded(
  url: URL,
  maxBytes: number,
  label: string,
  fetchRemote: ChatReleaseRemoteFetch
): Promise<unknown> {
  if (url.protocol === 'file:') {
    return readJsonFile(fileURLToPath(url), maxBytes, label)
  }
  const response = await fetchRemote(url.href, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!response.ok || !response.body) {
    throw new ChatReleaseSourceError(`Download failed with status ${response.status}`)
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      return parseJson(Buffer.concat(chunks), label)
    }
    total += value.length
    if (total > maxBytes) {
      await reader.cancel()
      throw new ChatReleaseSourceError('Download exceeds the size cap')
    }
    chunks.push(Buffer.from(value))
  }
}

/**
 * Reads the feed, then the envelope its `latest` entry points to. Returns null without downloading
 * the envelope when `isKnownVersion` says the feed's version is already installed.
 */
export async function fetchLatestChatReleaseEnvelope(
  feed: URL,
  fetchRemote: ChatReleaseRemoteFetch,
  isKnownVersion: (version: string) => Promise<boolean>
): Promise<{ envelope: unknown } | null> {
  const body = await readBounded(feed, FEED_MAX_BYTES, 'Feed', fetchRemote)
  const latest = typeof body === 'object' && body !== null && 'latest' in body ? body.latest : null
  if (
    typeof latest !== 'object' ||
    latest === null ||
    !('version' in latest) ||
    !('url' in latest) ||
    typeof latest.version !== 'string' ||
    typeof latest.url !== 'string'
  ) {
    throw new ChatReleaseSourceError('Feed has no latest release')
  }
  if (await isKnownVersion(latest.version)) {
    return null
  }
  const envelopeUrl = new URL(latest.url, feed)
  if (
    (envelopeUrl.protocol !== 'https:' && envelopeUrl.protocol !== 'file:') ||
    (feed.protocol === 'https:' && envelopeUrl.protocol !== 'https:')
  ) {
    throw new ChatReleaseSourceError('Feed points at a URL this build will not read')
  }
  return {
    envelope: await readBounded(
      envelopeUrl,
      CHAT_RELEASE_ENVELOPE_MAX_BYTES,
      'Envelope',
      fetchRemote
    )
  }
}
