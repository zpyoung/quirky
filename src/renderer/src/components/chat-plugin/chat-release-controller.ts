import type {
  ChatReleaseApi,
  ChatReleaseLoadable,
  ChatReleaseRef,
  ChatReleaseStatus
} from '../../../../shared/chat-plugin/chat-release-status'
import { chatSlotsSettled, subscribeChatSlotsSettled } from './chat-activation-gate'
import {
  loadChatRelease,
  unloadChatReleaseStyles,
  type ChatReleaseLoadResult
} from './chat-release-loader'
import type { ChatViewModule } from './chat-view-contract'
import {
  dismissChatViewRollbackNotice,
  noteChatViewRollback,
  readChatReleaseApi,
  resolveChatViewLoading,
  setActiveChatView,
  setAvatarChatViewOverride
} from './chat-view-registry'

export const CHAT_RELEASE_LOAD_TIMEOUT_MS = 5_000
export const CHAT_RELEASE_CONFIRM_DELAY_MS = 10_000

const MAX_STARTUP_FALLBACK_HOPS = 4

type ChatViewRelease = ChatReleaseRef | 'bundled'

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

async function loadBundledView(): Promise<ChatViewModule> {
  // dynamic: the view registry is the only static importer of the bundled entry
  const { chatViewModule } = await import('../chat/chat-view-entry')
  return chatViewModule
}

function loadWithinTimeout(entry: ChatReleaseLoadable): Promise<ChatReleaseLoadResult> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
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
  private avatarKey: string | null = null
  private avatarRun = 0
  private unsubscribeChanged: (() => void) | null = null
  private readonly modules = new Map<string, ChatViewModule>()
  private readonly offeredCandidates = new Set<string>()
  private readonly abandonedSwaps = new Set<string>()
  private readonly settleWaiters = new Set<() => void>()

  constructor(private readonly api: ChatReleaseApi) {}

  start(): void {
    this.unsubscribeChanged = this.api.onChanged((status) => {
      this.latest = status
      for (const recheck of this.settleWaiters) {
        recheck()
      }
      this.evaluate()
    })
    void this.boot()
  }

  stop(): void {
    this.disposed = true
    this.unsubscribeChanged?.()
    this.unsubscribeChanged = null
    this.clearConfirm()
    for (const recheck of this.settleWaiters) {
      recheck()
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
      unloadChatReleaseStyles(entry.releaseId)
    }
    return loaded
  }

  private show(module: ChatViewModule, release: ChatViewRelease): void {
    this.shown = release
    this.abandonedSwaps.clear()
    setActiveChatView(module, release)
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
    if (!status.trial && candidate && !this.offeredCandidates.has(candidate.releaseId)) {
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
      let restored: ChatViewRelease = 'bundled'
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
      module ??= await loadBundledView()
      if (this.disposed) {
        return
      }
      this.show(module, restored)
      noteChatViewRollback(failed, restored)
      this.modules.delete(failed.releaseId)
      unloadChatReleaseStyles(failed.releaseId)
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
    let module: ChatViewModule
    if (entry) {
      const loaded = await this.load(entry)
      if (!loaded.ok) {
        this.abandonedSwaps.add(key)
        await this.api.reportFailure(entry.releaseId, loaded.reason, loaded.detail)
        return
      }
      module = loaded.module
    } else {
      module = await loadBundledView()
    }
    const stillWanted = (): boolean => this.latest !== null && effectiveKey(this.latest) === key
    if (!(await this.waitUntilSettled(stillWanted))) {
      return
    }
    this.show(module, entry ? refOf(entry) : 'bundled')
    if (entry && this.latest?.trial?.releaseId === entry.releaseId) {
      this.armConfirm(entry.releaseId)
    }
  }

  private async activateCandidate(entry: ChatReleaseLoadable): Promise<void> {
    const loaded = await this.load(entry)
    if (!loaded.ok) {
      await this.reportCandidateFailure(entry.releaseId, loaded.reason, loaded.detail)
      return
    }
    const stillWanted = (): boolean =>
      this.latest !== null &&
      this.latest.candidate?.releaseId === entry.releaseId &&
      this.latest.trial === null &&
      effectiveKey(this.latest) === releaseKey(this.shown)
    if (!(await this.waitUntilSettled(stillWanted))) {
      return
    }
    await this.api.beginTrial(entry.releaseId)
    if (this.disposed) {
      return
    }
    this.show(loaded.module, refOf(entry))
    this.armConfirm(entry.releaseId)
  }

  private async reportCandidateFailure(
    releaseId: string,
    reason: 'incompatible-host' | 'load-error',
    detail: string
  ): Promise<void> {
    const status = await this.api.reportFailure(releaseId, reason, detail)
    if (status.candidate?.releaseId !== releaseId) {
      return
    }
    // main fails only an open trial or the active release, so a candidate has to be trialed to be recorded
    await this.api.beginTrial(releaseId)
    await this.api.reportFailure(releaseId, reason, detail)
  }

  private waitUntilSettled(stillWanted: () => boolean): Promise<boolean> {
    return new Promise((resolve) => {
      let unsubscribe = (): void => {}
      const recheck = (): void => {
        if (this.disposed || !stillWanted()) {
          finish(false)
        } else if (chatSlotsSettled().settled) {
          finish(true)
        }
      }
      const finish = (result: boolean): void => {
        unsubscribe()
        this.settleWaiters.delete(recheck)
        resolve(result)
      }
      this.settleWaiters.add(recheck)
      unsubscribe = subscribeChatSlotsSettled(recheck)
      recheck()
    })
  }

  private armConfirm(releaseId: string): void {
    this.clearConfirm()
    this.confirmTimer = setTimeout(() => {
      this.confirmTimer = null
      void this.confirm(releaseId)
    }, CHAT_RELEASE_CONFIRM_DELAY_MS)
  }

  private clearConfirm(): void {
    if (this.confirmTimer) {
      clearTimeout(this.confirmTimer)
      this.confirmTimer = null
    }
  }

  private async confirm(releaseId: string): Promise<void> {
    if (this.disposed || releaseKey(this.shown) !== releaseId) {
      return
    }
    try {
      await this.api.confirmTrial(releaseId)
    } catch (error) {
      console.warn('[chat-release] confirming the trial failed', error)
      return
    }
    if (!this.disposed && releaseKey(this.shown) === releaseId) {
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
      setAvatarChatViewOverride(null)
      return
    }
    void this.load(wanted).then((loaded) => {
      if (loaded.ok && !this.disposed && run === this.avatarRun) {
        setAvatarChatViewOverride({ module: loaded.module, release: refOf(wanted) })
      }
    })
  }
}

/**
 * Starts the Chat release sequence for this window and returns its stop function. Without the
 * preload bridge (web client) nothing runs and the registry already shows the bundled view.
 */
export function startChatReleaseController(): () => void {
  const api = readChatReleaseApi()
  if (!api) {
    return () => {}
  }
  const controller = new ChatReleaseController(api)
  controller.start()
  return () => controller.stop()
}
