import type { AtomicSnapshotWriter } from '../persistence/atomic-snapshot-writer'
import type { ChatReleaseManifest } from '../../shared/chat-plugin/chat-release-manifest'
import type {
  ChatReleaseFailureReason,
  ChatReleaseLoadable,
  ChatReleaseRef,
  ChatReleaseState,
  ChatReleaseStatus
} from '../../shared/chat-plugin/chat-release-status'
import { chatReleaseUrl } from './chat-release-protocol'
import {
  ChatReleaseSourceError,
  chatReleaseFeedUrl,
  createTrialWatchdog,
  fetchLatestChatReleaseEnvelope,
  readChatReleaseEnvelopeFile,
  recoverChatReleaseAtStartup,
  type ChatReleaseRemoteFetch
} from './chat-release-recovery'
import {
  beginTrial,
  chatReleaseRollbackTarget,
  confirmTrial,
  createChatReleaseStateWriter,
  effectiveChatRelease,
  emptyChatReleaseState,
  failActive,
  failTrial,
  loadChatReleaseState,
  offerCandidate,
  rejectCandidate,
  retainedChatReleaseIds,
  rollBackToBundled,
  saveChatReleaseState,
  trackChatReleaseFallback,
  type ChatReleaseFallbackMark
} from './chat-release-state'
import { installVerifiedRelease, pruneReleases, readStoredRelease } from './chat-release-store'
import { chatReleaseTrustedKeys } from './chat-release-trust'
import { verifyChatReleaseEnvelope } from './chat-release-verify'

const RECOVERY_ENV = 'QUIRKY_PLUGIN_RECOVERY'
const TRIAL_CONFIRM_TIMEOUT_MS = 60_000
const UNRESPONSIVE_FAIL_MS = 10_000
const MAX_DETAIL_CHARS = 500

export type ChatReleaseErrorCode =
  | 'not-available'
  | 'invalid-release'
  | 'invalid-transition'
  | 'missing-files'
  | 'update-failed'

/** Thrown to IPC callers; the message always starts with the code so the renderer can match on it. */
export class ChatReleaseError extends Error {
  constructor(
    readonly code: ChatReleaseErrorCode,
    detail: string
  ) {
    super(`${code}: ${detail}`)
    this.name = 'ChatReleaseError'
  }
}

export type ChatReleaseServiceDeps = {
  /** `<userData>/chat-releases`. */
  root: string
  isPackaged: boolean
  env: NodeJS.ProcessEnv
  /** Fetches https feed and envelope URLs; the app passes `net.fetch` so the proxy settings apply. */
  fetchRemote?: ChatReleaseRemoteFetch
  log?: (event: string, data: Record<string, string | number>) => void
  recordBreadcrumb?: (name: string, data: Record<string, string | number>) => void
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The single owner of Chat release state and the on-disk store. Every mutation runs through one
 * queue, so state writes and store pruning never interleave.
 */
export class ChatReleaseService {
  private readonly writer: AtomicSnapshotWriter
  private readonly manifests = new Map<string, ChatReleaseManifest>()
  private readonly listeners = new Set<(status: ChatReleaseStatus) => void>()
  private readonly watchdog = createTrialWatchdog({
    confirmTimeoutMs: TRIAL_CONFIRM_TIMEOUT_MS,
    hangMs: UNRESPONSIVE_FAIL_MS,
    onConfirmTimeout: (releaseId) => this.failStalledTrial('confirm-timeout', releaseId),
    onHung: () => this.failStalledTrial('unresponsive')
  })
  private readonly recoveryMode: boolean
  private tail: Promise<void> = Promise.resolve()
  private init: Promise<void> | null = null
  private state: ChatReleaseState = emptyChatReleaseState()
  private fellBackTo: ChatReleaseFallbackMark = null
  private windowReloader: (() => void) | null = null
  private checkInFlight: Promise<void> | null = null
  private checking = false
  private updateError: string | null = null

  constructor(private readonly deps: ChatReleaseServiceDeps) {
    this.writer = createChatReleaseStateWriter(deps.root)
    this.recoveryMode = deps.env[RECOVERY_ENV] === '1'
  }

  getStatus(): Promise<ChatReleaseStatus> {
    return this.run(() => this.buildStatus())
  }

  onChanged(listener: (status: ChatReleaseStatus) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  setWindowReloader(reload: (() => void) | null): void {
    this.windowReloader = reload
  }

  checkForUpdate(): Promise<ChatReleaseStatus> {
    const feed = chatReleaseFeedUrl(this.deps.env)
    if (!feed || this.recoveryMode) {
      return this.getStatus()
    }
    this.checkInFlight ??= this.runUpdateCheck(feed).finally(() => {
      this.checkInFlight = null
    })
    return this.checkInFlight.then(() => this.getStatus())
  }

  async installFromFile(path: string): Promise<ChatReleaseStatus> {
    this.requireUnpackaged('installFromFile')
    if (this.recoveryMode) {
      return this.getStatus()
    }
    const envelope = await readChatReleaseEnvelopeFile(path).catch((error: unknown) => {
      throw error instanceof ChatReleaseSourceError
        ? new ChatReleaseError('invalid-release', error.message)
        : error
    })
    if ((await this.offerEnvelope(envelope)) === 'unchanged') {
      throw new ChatReleaseError('invalid-transition', 'Release is already installed or has failed')
    }
    return this.getStatus()
  }

  beginTrial(releaseId: string): Promise<ChatReleaseStatus> {
    return this.mutate(async () => {
      const ref = [this.state.candidate, this.state.previous].find(
        (known) => known?.releaseId === releaseId
      )
      if (!ref) {
        throw new ChatReleaseError('invalid-transition', 'Release is not a candidate or rollback')
      }
      await this.startTrial(ref)
      return this.buildStatus()
    })
  }

  confirmTrial(releaseId: string): Promise<ChatReleaseStatus> {
    return this.mutate(async () => {
      const next = confirmTrial(this.state, releaseId)
      if (next === this.state) {
        throw new ChatReleaseError('invalid-transition', 'No open trial for this release')
      }
      await this.commit(next)
      this.log('confirm', next.active)
      return this.buildStatus()
    })
  }

  reportFailure(
    releaseId: string,
    reason: ChatReleaseFailureReason,
    detail: string
  ): Promise<ChatReleaseStatus> {
    return this.mutate(async () => {
      await this.applyFailure(releaseId, reason, detail)
      return this.buildStatus()
    })
  }

  rollBack(): Promise<ChatReleaseStatus> {
    return this.mutate(async () => {
      const target = chatReleaseRollbackTarget(this.state)
      if (target === null) {
        throw new ChatReleaseError('invalid-transition', 'There is nothing to roll back to')
      }
      if (target === 'bundled') {
        const from = effectiveChatRelease(this.state)
        await this.commit(rollBackToBundled(this.state))
        this.log('rollback', from, { target: 'bundled' })
      } else {
        await this.startTrial(target)
        this.log('rollback', target, { target: 'previous' })
      }
      return this.buildStatus()
    })
  }

  /**
   * Fails the open trial or the effective release as `render-error`, then reloads the main window.
   * A release the service already fell back to after a failure is reloaded onto, not failed.
   */
  async recoverWindow(): Promise<void> {
    await this.run(async () => {
      if (!this.recoveryMode) {
        const failing = effectiveChatRelease(this.state)?.releaseId
        if (failing && this.fellBackTo?.releaseId !== failing) {
          await this.applyFailure(failing, 'render-error')
        }
      }
      this.reloadWindow()
    })
  }

  async setAvatarOverride(releaseId: string | null): Promise<ChatReleaseStatus> {
    this.requireUnpackaged('setAvatarOverride')
    return this.mutate(async () => {
      let avatarOverride: ChatReleaseRef | null = null
      if (releaseId !== null) {
        const stored = await readStoredRelease(this.deps.root, releaseId)
        if (!stored) {
          throw new ChatReleaseError('missing-files', 'Release is not installed')
        }
        avatarOverride = { releaseId, version: stored.manifest.version }
      }
      await this.commit({ ...this.state, avatarOverride })
      this.log('avatar-override', avatarOverride)
      return this.buildStatus()
    })
  }

  /** Fails an open trial for a renderer that died; the existing renderer recovery does the reload. */
  async onRendererGone(): Promise<void> {
    this.watchdog.responsive()
    await this.run(() => this.failOpenTrial('renderer-gone')).then(
      () => {},
      (error: unknown) => this.log('renderer-gone-failed', null, { error: describeError(error) })
    )
  }

  onRendererUnresponsive(): void {
    this.watchdog.unresponsive()
  }

  onRendererResponsive(): void {
    this.watchdog.responsive()
  }

  /** Fails the open trial (when `releaseId` still names it) and reloads, as the renderer cannot. */
  private failStalledTrial(reason: ChatReleaseFailureReason, releaseId?: string): void {
    this.run(async () => {
      if (releaseId && this.state.trial?.release.releaseId !== releaseId) {
        return
      }
      if (await this.failOpenTrial(reason)) {
        this.reloadWindow()
      }
    }).catch((error: unknown) =>
      this.log('stalled-trial-failed', null, { reason, error: describeError(error) })
    )
  }

  /** Recovery mode shows the bundled release without touching state, so every change is a no-op. */
  private mutate(task: () => Promise<ChatReleaseStatus>): Promise<ChatReleaseStatus> {
    return this.recoveryMode ? this.getStatus() : this.run(task)
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task)
    this.tail = result.then(
      () => {},
      () => {}
    )
    return result
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      await (this.init ??= this.recoverAtStart())
      return task()
    })
  }

  private async recoverAtStart(): Promise<void> {
    const loaded = await loadChatReleaseState(this.deps.root)
    if (this.recoveryMode) {
      this.state = loaded
      return
    }
    const { state, events } = await recoverChatReleaseAtStartup(loaded, this.deps.root)
    for (const event of events) {
      this.log(event.kind, event.release)
    }
    this.state = state
    this.fellBackTo = trackChatReleaseFallback(null, state, null)
    try {
      await (state === loaded ? this.prune(state) : this.commit(state))
    } catch (error) {
      this.log('startup-persist-failed', null, { error: describeError(error) })
    }
  }

  private async commit(next: ChatReleaseState): Promise<void> {
    await saveChatReleaseState(this.writer, next)
    this.fellBackTo = trackChatReleaseFallback(this.state, next, this.fellBackTo)
    this.state = next
    if (!next.trial) {
      this.watchdog.disarm()
    }
    await this.prune(next)
    this.emitChanged()
  }

  private async prune(state: ChatReleaseState): Promise<void> {
    const keep = retainedChatReleaseIds(state)
    for (const releaseId of this.manifests.keys()) {
      if (!keep.has(releaseId)) {
        this.manifests.delete(releaseId)
      }
    }
    await pruneReleases(this.deps.root, keep).catch((error: unknown) =>
      this.log('prune-failed', null, { error: describeError(error) })
    )
  }

  private emitChanged(): void {
    if (this.listeners.size === 0) {
      return
    }
    void this.run(() => this.buildStatus()).then(
      (status) => {
        for (const listener of this.listeners) {
          try {
            listener(status)
          } catch (error) {
            this.log('listener-failed', null, { error: describeError(error) })
          }
        }
      },
      () => {}
    )
  }

  /** Re-hashes the release before trialing it; a candidate that fails is dropped. */
  private async startTrial(ref: ChatReleaseRef): Promise<void> {
    if (!(await readStoredRelease(this.deps.root, ref.releaseId))) {
      if (this.state.candidate?.releaseId === ref.releaseId) {
        await this.commit({ ...this.state, candidate: null })
      }
      throw new ChatReleaseError('missing-files', 'Release files are missing or altered')
    }
    const next = beginTrial(this.state, ref)
    if (next === this.state) {
      throw new ChatReleaseError('invalid-transition', 'A trial is already open or release failed')
    }
    await this.commit(next)
    this.log('trial-begin', ref)
    this.watchdog.arm(ref.releaseId)
  }

  private async failOpenTrial(reason: ChatReleaseFailureReason): Promise<boolean> {
    const trialId = this.state.trial?.release.releaseId
    return trialId ? this.applyFailure(trialId, reason) : false
  }

  /** `failTrial` for the open trial, else `failActive` for the active release, else `rejectCandidate` for the candidate. */
  private async applyFailure(
    releaseId: string,
    reason: ChatReleaseFailureReason,
    detail?: string
  ): Promise<boolean> {
    if (this.recoveryMode) {
      return false
    }
    const { trial, active, candidate } = this.state
    const transitions = [
      ['trial-failed', trial?.release, failTrial],
      ['active-failed', active, failActive],
      ['candidate-rejected', candidate, rejectCandidate]
    ] as const
    const match = transitions.find(([, ref]) => ref?.releaseId === releaseId)
    const failing = match?.[1]
    const next = match?.[2](this.state, releaseId, reason)
    if (!match || !failing || !next || next === this.state) {
      return false
    }
    const event = match[0]
    await this.commit(next)
    const extra = {
      reason,
      ...(detail ? { detail: detail.slice(0, MAX_DETAIL_CHARS) } : {})
    }
    this.log(event, failing, extra)
    if (event === 'trial-failed') {
      this.deps.recordBreadcrumb?.('chat_release_trial_failed', {
        releaseId: failing.releaseId,
        version: failing.version,
        reason
      })
    }
    return true
  }

  private reloadWindow(): void {
    this.log('recovery-reload', null)
    this.deps.recordBreadcrumb?.('chat_release_recovery_reload', {})
    try {
      this.windowReloader?.()
    } catch (error) {
      this.log('recovery-reload-failed', null, { error: describeError(error) })
    }
  }

  private requireUnpackaged(operation: string): void {
    if (this.deps.isPackaged) {
      throw new ChatReleaseError('not-available', `${operation} is unavailable in packaged builds`)
    }
  }

  private async runUpdateCheck(feed: URL): Promise<void> {
    this.setChecking(true)
    try {
      const fetchRemote = this.deps.fetchRemote ?? ((url, init) => fetch(url, init))
      const latest = await fetchLatestChatReleaseEnvelope(feed, fetchRemote, (version) =>
        this.isKnownVersion(version)
      )
      if (latest) {
        await this.offerEnvelope(latest.envelope)
      }
      this.updateError = null
    } catch (error) {
      this.log('update-check-failed', null, { error: describeError(error) })
      this.updateError =
        error instanceof ChatReleaseError
          ? error.message
          : error instanceof ChatReleaseSourceError
            ? `update-failed: ${error.message}`
            : 'update-failed: Update check failed'
    } finally {
      this.setChecking(false)
    }
  }

  private setChecking(checking: boolean): void {
    this.checking = checking
    this.emitChanged()
  }

  private isKnownVersion(version: string): Promise<boolean> {
    return this.run(async () => {
      const { active, previous, candidate, trial } = this.state
      return [active, previous, candidate, trial?.release].some((ref) => ref?.version === version)
    })
  }

  /**
   * Verifies, installs and offers an envelope as the candidate. Verification runs before anything
   * touches disk; a release that would not be offered (failed, active, previous) is not installed.
   */
  private async offerEnvelope(envelope: unknown): Promise<'offered' | 'unchanged'> {
    const verified = verifyChatReleaseEnvelope(
      envelope,
      chatReleaseTrustedKeys(this.deps.env, this.deps.isPackaged)
    )
    if (!verified.ok) {
      throw new ChatReleaseError('invalid-release', `${verified.reason}: ${verified.detail}`)
    }
    const ref = { releaseId: verified.releaseId, version: verified.manifest.version }
    return this.run(async () => {
      const next =
        this.state.candidate?.releaseId === ref.releaseId
          ? this.state
          : offerCandidate(this.state, ref)
      if (next === this.state) {
        return 'unchanged'
      }
      await installVerifiedRelease(this.deps.root, verified)
      await this.commit(next)
      this.log('candidate', ref)
      return 'offered'
    })
  }

  private async loadable(ref: ChatReleaseRef | null): Promise<ChatReleaseLoadable | null> {
    if (!ref) {
      return null
    }
    let manifest = this.manifests.get(ref.releaseId)
    if (!manifest) {
      manifest = (await readStoredRelease(this.deps.root, ref.releaseId))?.manifest
      if (!manifest) {
        return null
      }
      this.manifests.set(ref.releaseId, manifest)
    }
    return {
      ...ref,
      url: chatReleaseUrl(ref.releaseId, manifest.entry),
      styles: manifest.styles.map((style) => chatReleaseUrl(ref.releaseId, style)),
      requires: manifest.requires
    }
  }

  private async buildStatus(): Promise<ChatReleaseStatus> {
    const { state, recoveryMode } = this
    const shown = recoveryMode
      ? { ...state, active: null, trial: null, candidate: null, avatarOverride: null }
      : state
    const [effective, avatarOverride, candidate] = await Promise.all([
      this.loadable(effectiveChatRelease(shown)),
      this.loadable(shown.avatarOverride),
      this.loadable(shown.candidate)
    ])
    return {
      effective,
      avatarOverride,
      candidate,
      trial: shown.trial?.release ?? null,
      previous: state.previous,
      rollbackTarget: chatReleaseRollbackTarget(state),
      lastFailure: state.lastFailure,
      updateSource: chatReleaseFeedUrl(this.deps.env) ? 'configured' : 'none',
      checking: this.checking,
      updateError: this.updateError,
      recoveryMode
    }
  }

  private log(
    event: string,
    release: ChatReleaseRef | null,
    extra: Record<string, string | number> = {}
  ): void {
    const data = release
      ? { releaseId: release.releaseId, version: release.version, ...extra }
      : extra
    if (this.deps.log) {
      this.deps.log(event, data)
    } else {
      console.info(`[chat-release] ${event}`, data)
    }
  }
}

let service: ChatReleaseService | null = null

/** Creates the process-wide service and begins startup recovery. */
export function startChatReleaseService(deps: ChatReleaseServiceDeps): ChatReleaseService {
  service = new ChatReleaseService(deps)
  void service.getStatus().catch(() => {})
  return service
}

export function getChatReleaseService(): ChatReleaseService | null {
  return service
}
