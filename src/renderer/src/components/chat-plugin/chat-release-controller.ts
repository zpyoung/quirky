import type {
  ChatReleaseApi,
  ChatReleaseLoadable,
  ChatReleaseRef,
  ChatReleaseStatus
} from '../../../../shared/chat-plugin/chat-release-status'
import { listMountedChatSlots, subscribeMountedChatSlots } from './chat-mounted-slots'
import {
  abandonChatReleaseLoad,
  applyChatReleaseStyles,
  loadChatRelease,
  unloadChatReleaseStyles,
  type ChatReleaseLoadResult
} from './chat-release-loader'
import { ChatReleaseSuspension } from './chat-release-suspension'
import type { ChatViewModule } from './chat-view-contract'
import {
  dismissChatViewRollbackNotice,
  noteChatViewRollback,
  readChatReleaseApi,
  resolveChatViewLoading,
  setActiveChatView,
  setAvatarChatViewOverride,
  setBundledChatView
} from './chat-view-registry'

export const CHAT_RELEASE_LOAD_TIMEOUT_MS = 5_000
export const CHAT_RELEASE_CONFIRM_DELAY_MS = 10_000
// main fails a trial that is still open after 60 seconds
export const CHAT_RELEASE_CONFIRM_FALLBACK_MS = 50_000

const MAX_STARTUP_FALLBACK_HOPS = 4

type ChatViewRelease = ChatReleaseRef | 'bundled'

export type ChatReleasePresentation = {
  isOverridden(): boolean
  subscribe(listener: () => void): () => void
  trialStarting(starting: boolean): void
}

function releaseKey(release: ChatViewRelease | null): string | null {
  if (release === null) {
    return null
  }
  return release === 'bundled' ? 'bundled' : release.releaseId
}

function effectiveKey(status: ChatReleaseStatus): string {
  return status.effective?.releaseId ?? 'bundled'
}

function refOf(entry: ChatReleaseLoadable): ChatReleaseRef {
  return { releaseId: entry.releaseId, version: entry.version }
}

function loadWithinTimeout(entry: ChatReleaseLoadable): Promise<ChatReleaseLoadResult> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      abandonChatReleaseLoad(entry.releaseId)
      resolve({
        ok: false,
        reason: 'load-error',
        detail: `Timed out after ${CHAT_RELEASE_LOAD_TIMEOUT_MS / 1000} seconds`
      })
    }, CHAT_RELEASE_LOAD_TIMEOUT_MS)
    loadChatRelease(entry).then(
      (result) => {
        clearTimeout(timer)
        resolve(result)
      },
      (error: unknown) => {
        clearTimeout(timer)
        resolve({
          ok: false,
          reason: 'load-error',
          detail: error instanceof Error ? error.message : String(error)
        })
      }
    )
  })
}

/**
 * Drives which Chat release the window renders: loads the effective release at startup, trials a
 * downloaded candidate once every chat is settled, and follows rollbacks and failures main
 * reports. Release state itself is owned by main; this only mirrors and acts on its status.
 */
class ChatReleaseController {
  private disposed = false
  private shown: ChatViewRelease | null = null
  private latest: ChatReleaseStatus | null = null
  private busy = false
  private restoring = false
  private confirmTimer: ReturnType<typeof setTimeout> | null = null
  private confirmFallbackTimer: ReturnType<typeof setTimeout> | null = null
  private stopWatchingSlots: (() => void) | null = null
  private avatarShown: string | null = null
  private avatarKey: string | null = null
  private avatarRun = 0
  private unsubscribeChanged: (() => void) | null = null
  private unsubscribePresentation: (() => void) | undefined
  private localOverride = false
  private readonly modules = new Map<string, ChatViewModule>()
  private readonly offeredCandidates = new Set<string>()
  private readonly abandonedSwaps = new Set<string>()
  private readonly suspension = new ChatReleaseSuspension(() => this.disposed)

  constructor(
    private readonly api: ChatReleaseApi,
    private readonly presentation?: ChatReleasePresentation
  ) {}

  start(): void {
    if (this.presentation) {
      this.localOverride = this.presentation.isOverridden()
      this.unsubscribePresentation = this.presentation.subscribe(() => this.syncPresentation())
    }
    this.unsubscribeChanged = this.api.onChanged((status) => {
      this.latest = status
      this.suspension.recheck()
      this.evaluate()
    })
    void this.boot()
  }

  stop(): void {
    this.disposed = true
    this.unsubscribeChanged?.()
    this.unsubscribeChanged = null
    this.unsubscribePresentation?.()
    this.clearConfirm()
    this.suspension.recheck()
  }

  private syncPresentation(): void {
    this.localOverride = this.presentation?.isOverridden() ?? false
    const shown = releaseKey(this.shown)
    if (shown !== null && shown !== 'bundled') {
      this.applyStyles(shown)
    }
    if (this.avatarShown !== null && this.avatarShown !== shown) {
      this.applyStyles(this.avatarShown)
    }
    if (this.localOverride) {
      this.clearConfirm()
    } else if (shown !== null && this.latest?.trial?.releaseId === shown) {
      // A shadowed interval never counts toward a trial's visible quiet period.
      this.armConfirm(shown)
    }
    this.suspension.recheck()
    this.evaluate()
  }

  private applyStyles(releaseId: string): void {
    if (this.localOverride) {
      applyChatReleaseStyles(releaseId, false)
    } else {
      applyChatReleaseStyles(releaseId)
    }
  }

  private async boot(): Promise<void> {
    try {
      const status = await this.api.getStatus()
      this.latest ??= status
      await this.activateAtStartup(status)
    } catch (error) {
      console.warn('[chat-release] startup failed, using the bundled chat', error)
      if (!this.disposed && this.shown === null) {
        this.showBundledAtStartup()
      }
    }
    this.evaluate()
  }

  private showBundledAtStartup(): void {
    this.shown = 'bundled'
    resolveChatViewLoading()
  }

  private async activateAtStartup(initial: ChatReleaseStatus): Promise<void> {
    let status = initial
    for (let hop = 0; hop < MAX_STARTUP_FALLBACK_HOPS && status.effective; hop += 1) {
      const entry = status.effective
      const loaded = await this.load(entry)
      if (this.disposed) {
        return
      }
      if (loaded.ok) {
        this.show(loaded.module, refOf(entry))
        if (status.trial?.releaseId === entry.releaseId) {
          this.armConfirm(entry.releaseId)
        }
        return
      }
      status = await this.api.reportFailure(entry.releaseId, loaded.reason, loaded.detail)
      this.latest = status
    }
    if (!this.disposed) {
      this.showBundledAtStartup()
    }
  }

  private async load(entry: ChatReleaseLoadable): Promise<ChatReleaseLoadResult> {
    const cached = this.modules.get(entry.releaseId)
    if (cached) {
      return { ok: true, module: cached }
    }
    const loaded = await loadWithinTimeout(entry)
    if (loaded.ok) {
      this.modules.set(entry.releaseId, loaded.module)
    } else {
      this.unloadIfUnused(entry.releaseId)
    }
    return loaded
  }

  /** Drops a release's stylesheets and cached module once neither the shared view nor Avatar shows it. */
  private unloadIfUnused(releaseId: string): void {
    if (releaseKey(this.shown) === releaseId || this.avatarShown === releaseId) {
      return
    }
    this.modules.delete(releaseId)
    unloadChatReleaseStyles(releaseId)
  }

  private show(module: ChatViewModule, release: ChatReleaseRef): void {
    const previous = releaseKey(this.shown)
    this.applyStyles(release.releaseId)
    this.shown = release
    this.abandonedSwaps.clear()
    setActiveChatView(module, release)
    if (previous !== null && previous !== 'bundled' && previous !== release.releaseId) {
      this.unloadIfUnused(previous)
    }
  }

  private showBundled(): void {
    const previous = releaseKey(this.shown)
    this.shown = 'bundled'
    this.abandonedSwaps.clear()
    setBundledChatView()
    if (previous !== null && previous !== 'bundled') {
      this.unloadIfUnused(previous)
    }
  }

  /** The one place that decides what, if anything, to do about the latest status. */
  private evaluate(): void {
    const status = this.latest
    if (!status || this.disposed || this.shown === null) {
      return
    }
    this.syncAvatarOverride(status)
    const failed = this.failedShownRelease(status)
    if (failed) {
      void this.restoreAfterFailure(status, failed)
      return
    }
    if (this.busy) {
      return
    }
    const effective = effectiveKey(status)
    if (effective !== releaseKey(this.shown)) {
      if (!this.abandonedSwaps.has(effective)) {
        this.run(() => this.swapToEffective(status))
      }
      return
    }
    const candidate = status.candidate
    if (
      !this.localOverride &&
      !status.trial &&
      candidate &&
      !this.offeredCandidates.has(candidate.releaseId)
    ) {
      this.offeredCandidates.add(candidate.releaseId)
      this.run(() => this.activateCandidate(candidate))
    }
  }

  private run(task: () => Promise<void>): void {
    this.busy = true
    task()
      .catch((error: unknown) => console.warn('[chat-release] activation failed', error))
      .finally(() => {
        this.busy = false
        this.evaluate()
      })
  }

  private failedShownRelease(status: ChatReleaseStatus): ChatReleaseRef | null {
    const shown = this.shown
    const failure = status.lastFailure
    if (shown === null || shown === 'bundled' || !failure) {
      return null
    }
    if (failure.release.releaseId !== shown.releaseId) {
      return null
    }
    return effectiveKey(status) === shown.releaseId ? null : failure.release
  }

  /** Puts back what main now says is effective, without the settle gate: the failed view is already broken. */
  private async restoreAfterFailure(
    status: ChatReleaseStatus,
    failed: ChatReleaseRef
  ): Promise<void> {
    if (this.restoring) {
      return
    }
    this.restoring = true
    this.clearConfirm()
    try {
      const entry = status.effective
      let restored: ChatReleaseRef | null = null
      let module: ChatViewModule | null = null
      if (entry) {
        const loaded = await this.load(entry)
        if (loaded.ok) {
          module = loaded.module
          restored = refOf(entry)
        } else {
          await this.api.reportFailure(entry.releaseId, loaded.reason, loaded.detail)
        }
      }
      if (this.disposed) {
        return
      }
      if (module && restored) {
        this.show(module, restored)
      } else {
        this.showBundled()
      }
      noteChatViewRollback(failed, restored ?? 'bundled')
      this.modules.delete(failed.releaseId)
      this.unloadIfUnused(failed.releaseId)
    } catch (error) {
      console.warn('[chat-release] restoring the previous chat failed', error)
    } finally {
      this.restoring = false
      this.evaluate()
    }
  }

  private async swapToEffective(status: ChatReleaseStatus): Promise<void> {
    const entry = status.effective
    const key = effectiveKey(status)
    let module: ChatViewModule | null = null
    if (entry) {
      const loaded = await this.load(entry)
      if (!loaded.ok) {
        this.abandonedSwaps.add(key)
        await this.api.reportFailure(entry.releaseId, loaded.reason, loaded.detail)
        return
      }
      module = loaded.module
    }
    const stillWanted = (): boolean => this.latest !== null && effectiveKey(this.latest) === key
    if (!(await this.suspension.waitUntilSettled(stillWanted))) {
      if (entry) {
        this.unloadIfUnused(entry.releaseId)
      }
      return
    }
    if (!entry || !module) {
      this.showBundled()
      return
    }
    this.show(module, refOf(entry))
    if (this.latest?.trial?.releaseId === entry.releaseId) {
      this.armConfirm(entry.releaseId)
    }
  }

  private async activateCandidate(entry: ChatReleaseLoadable): Promise<void> {
    const loaded = await this.load(entry)
    if (this.localOverride) {
      this.offeredCandidates.delete(entry.releaseId)
      if (loaded.ok) {
        this.unloadIfUnused(entry.releaseId)
      }
      return
    }
    if (!loaded.ok) {
      await this.api.reportFailure(entry.releaseId, loaded.reason, loaded.detail)
      return
    }
    let shadowed = false
    const stillWanted = (): boolean => {
      if (this.localOverride) {
        shadowed = true
        return false
      }
      return (
        this.latest !== null &&
        this.latest.candidate?.releaseId === entry.releaseId &&
        this.latest.trial === null &&
        effectiveKey(this.latest) === releaseKey(this.shown)
      )
    }
    if (
      !(await this.suspension.waitUntilSettled(stillWanted)) ||
      this.disposed ||
      this.localOverride
    ) {
      if (shadowed || this.localOverride) {
        this.offeredCandidates.delete(entry.releaseId)
      }
      this.unloadIfUnused(entry.releaseId)
      return
    }
    this.presentation?.trialStarting(true)
    try {
      const trialStatus = await this.api.beginTrial(entry.releaseId)
      if (this.disposed) {
        return
      }
      this.latest = trialStatus
      this.show(loaded.module, refOf(entry))
      this.armConfirm(entry.releaseId)
    } finally {
      this.presentation?.trialStarting(false)
    }
  }

  /**
   * Confirms once a mounted slot has had the release for the quiet period, so a view that fails on
   * its first render fails the trial. Without any slot the confirm still goes out before main's
   * own trial timeout would fail a release nothing could have rendered.
   */
  private armConfirm(releaseId: string): void {
    this.clearConfirm()
    if (this.localOverride) {
      return
    }
    const confirmNow = (): void => {
      this.clearConfirm()
      void this.confirm(releaseId)
    }
    this.confirmFallbackTimer = setTimeout(confirmNow, CHAT_RELEASE_CONFIRM_FALLBACK_MS)
    const startQuietPeriod = (): void => {
      if (this.confirmTimer || listMountedChatSlots().length === 0) {
        return
      }
      this.confirmTimer = setTimeout(confirmNow, CHAT_RELEASE_CONFIRM_DELAY_MS)
    }
    this.stopWatchingSlots = subscribeMountedChatSlots(startQuietPeriod)
    startQuietPeriod()
  }

  private clearConfirm(): void {
    for (const timer of [this.confirmTimer, this.confirmFallbackTimer]) {
      if (timer) {
        clearTimeout(timer)
      }
    }
    this.confirmTimer = null
    this.confirmFallbackTimer = null
    this.stopWatchingSlots?.()
    this.stopWatchingSlots = null
  }

  private async confirm(releaseId: string): Promise<void> {
    if (this.disposed || this.localOverride || releaseKey(this.shown) !== releaseId) {
      return
    }
    try {
      await this.api.confirmTrial(releaseId)
    } catch (error) {
      console.warn('[chat-release] confirming the trial failed', error)
      return
    }
    if (!this.disposed && !this.localOverride && releaseKey(this.shown) === releaseId) {
      dismissChatViewRollbackNotice()
    }
  }

  private syncAvatarOverride(status: ChatReleaseStatus): void {
    const wanted = status.avatarOverride
    const key = wanted?.releaseId ?? null
    if (key === this.avatarKey) {
      return
    }
    this.avatarKey = key
    const run = (this.avatarRun += 1)
    if (!wanted) {
      this.clearAvatarOverride()
      return
    }
    void this.load(wanted).then((loaded) => this.settleAvatarLoad(wanted, run, loaded))
  }

  private settleAvatarLoad(
    wanted: ChatReleaseLoadable,
    run: number,
    loaded: ChatReleaseLoadResult
  ): void {
    if (this.disposed || run !== this.avatarRun) {
      return
    }
    if (!loaded.ok) {
      this.clearAvatarOverride()
      void this.reportAvatarFailure(wanted.releaseId, loaded)
      return
    }
    const previous = this.avatarShown
    this.applyStyles(wanted.releaseId)
    this.avatarShown = wanted.releaseId
    setAvatarChatViewOverride({ module: loaded.module, release: refOf(wanted) })
    if (previous !== null && previous !== wanted.releaseId) {
      this.unloadIfUnused(previous)
    }
  }

  private async reportAvatarFailure(
    releaseId: string,
    failure: Extract<ChatReleaseLoadResult, { ok: false }>
  ): Promise<void> {
    try {
      await this.api.reportFailure(releaseId, failure.reason, failure.detail)
    } catch (error) {
      console.warn('[chat-release] reporting the avatar override failure failed', error)
    }
  }

  /** Returns Avatar to the shared view and frees the override's stylesheets. */
  private clearAvatarOverride(): void {
    const previous = this.avatarShown
    this.avatarShown = null
    setAvatarChatViewOverride(null)
    if (previous !== null) {
      this.unloadIfUnused(previous)
    }
  }
}

/**
 * Starts the Chat release sequence for this window and returns its stop function. Without the
 * preload bridge (web client) nothing runs and the registry already shows the bundled view.
 */
export function startChatReleaseController(presentation?: ChatReleasePresentation): () => void {
  const api = readChatReleaseApi()
  if (!api) {
    return () => {}
  }
  const controller = new ChatReleaseController(api, presentation)
  controller.start()
  return () => controller.stop()
}
