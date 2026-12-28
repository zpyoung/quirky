import type {
  AvatarDownReason,
  AvatarLogKind,
  AvatarSessionState
} from '../../shared/avatar/avatar-types'
import { MERCURY_SUPERVISOR_AGENT } from '../../shared/mercury-profiles'
import { engineEligible } from './avatar-engine-launch'
import { readAvatarTail } from './avatar-host-turns'
import type { AvatarRuntimeDeps, AvatarSessionHost } from './avatar-runtime-ports'
import type { AvatarHostTurnQueue } from './avatar-host-turn-queue'
import type { AvatarRelaunch } from './avatar-session-relaunch'
import type { AvatarTurnTracker } from './avatar-turn-tracker'
import { type AvatarJournalPage, newestSequence } from './avatar-turn-reading'
import {
  avatarChatAgent,
  avatarSessionEngine,
  planAvatarStart,
  switchAvatarEngineWhenIdle,
  switchAvatarMercuryConnectionWhenIdle,
  withEngineSession,
  holdAvatarCards,
  remainingAvatarWakes,
  stateForMercurySwitch
} from './avatar-engine-plan'

type LifecycleHost = {
  state(): AvatarSessionState
  update(patch: Partial<AvatarSessionState>): void
  host(): Promise<AvatarSessionHost>
  attachedHost(): AvatarSessionHost | null
  launching(): boolean
  onDeath(sessionId: string): void
  setUsageSeen(sequence: number): void
  cancelTimer(): void
  log(kind: AvatarLogKind, body: Record<string, unknown>): void
  warn(message: string, fields: Record<string, unknown>): void
  turns: AvatarTurnTracker
  hostTurns: AvatarHostTurnQueue
  retired: Set<string>
  relaunch: AvatarRelaunch
}

/** Starts, resumes and switches the Avatar inside its runtime's serialized operation queue. */
export class AvatarSessionLifecycle {
  switching = false
  private stopDeathWatch: (() => void) | null = null
  private readonly loadedPendingWakeIds: Set<string>

  constructor(
    private readonly deps: AvatarRuntimeDeps,
    private readonly runtime: LifecycleHost
  ) {
    this.loadedPendingWakeIds = new Set(Object.keys(runtime.state().pendingWakes))
  }

  dispose(): void {
    this.stopDeathWatch?.()
    this.stopDeathWatch = null
  }

  async switchEngineWhenIdle(write: () => void, stopRunning: boolean): Promise<boolean> {
    const switched = await switchAvatarEngineWhenIdle(this.runtime.state(), write, stopRunning, {
      busy: (id) => this.isSessionBusy(id),
      retire: async (engine, id) => {
        this.rememberEngineSession(engine, id)
        if (this.runtime.attachedHost() !== null || this.runtime.state().status !== 'down') {
          await this.closeSession(id)
        }
      },
      down: () => {
        this.resetForSwitch()
        this.runtime.update({
          status: 'down',
          downReason: 'disabled',
          turnOriginsByTurnId: {},
          pendingWakes: {}
        })
      }
    })
    if (switched) {
      await this.startNow(true)
    }
    return switched
  }

  async switchMercuryConnection(
    shareHistory: boolean,
    write: () => Promise<void>
  ): Promise<boolean> {
    try {
      const next = stateForMercurySwitch(this.runtime.state(), shareHistory)
      const persist = async () => {
        this.deps.stateFile.save(next)
        try {
          await write()
        } catch (error) {
          this.deps.stateFile.save(this.runtime.state())
          throw error
        }
      }
      return await switchAvatarMercuryConnectionWhenIdle(
        this.runtime.state(),
        shareHistory,
        persist,
        {
          busy: (id) => this.isSessionBusy(id),
          beforeWrite: async (id) => {
            this.switching = true
            if (id) {
              await this.runtime.attachedHost()?.close(id, 'evict')
            }
          },
          onWriteRejected: async () => {
            this.switching = false
          },
          holdUnsent: async (id) => holdAvatarCards(await this.runtime.host(), id),
          commit: async (plan) => {
            if (plan.currentIsMercury) {
              this.resetForSwitch()
            }
            if (!shareHistory && plan.mercurySessionId) {
              this.runtime.retired.add(plan.mercurySessionId)
            }
            this.runtime.update(next)
            this.switching = false
            if (
              plan.currentIsMercury ||
              (!next.sessionId && avatarChatAgent(this.deps.mercury) === MERCURY_SUPERVISOR_AGENT)
            ) {
              await this.startNow(true)
            }
          }
        }
      )
    } finally {
      this.switching = false
    }
  }

  async startNow(owner: boolean): Promise<AvatarSessionState> {
    const settings = this.deps.settings()
    if (!this.deps.isDesktopHost || !settings.enabled) {
      await this.goDown('disabled')
      return { ...this.runtime.state() }
    }
    const agent = avatarChatAgent(this.deps.mercury)
    const plan = planAvatarStart({
      state: this.runtime.state(),
      agent,
      attached: this.runtime.attachedHost() !== null,
      claudeEligible: engineEligible(settings.engine.agent),
      mercuryBlock: agent === 'claude' ? null : (this.deps.mercury?.blocked() ?? null),
      health: (id) => this.deps.launcher.sessionHealth(id),
      ownerStart: owner,
      mercuryUnattended: this.deps.mercury?.unattendedReady?.() === true
    })
    if (plan.kind === 'keep') {
      return { ...this.runtime.state() }
    }
    if (plan.kind === 'down') {
      await this.goDown('no-eligible-engine')
      return { ...this.runtime.state() }
    }
    // An explicit recovery gets a new automatic-restart budget. A background start must
    // never clear it, nor may an idempotent enable of an already-running session.
    if (owner && this.runtime.state().status === 'down') {
      this.runtime.update({ restarts: [] })
    }
    this.stopDeathWatch ??= await this.deps.launcher.onDeath((died) => this.runtime.onDeath(died))
    const host = await this.runtime.host()
    const { sessionId } = this.runtime.state()
    const engine = avatarSessionEngine(this.runtime.state())
    if (sessionId && engine !== agent) {
      this.rememberEngineSession(engine, sessionId)
    }
    if (plan.kind === 'attach') {
      const home = await this.deps.launcher.ensureHome()
      const [page, working] = await Promise.all([
        readAvatarTail(host, plan.sessionId),
        host.isWorking(plan.sessionId)
      ])
      this.runtime.setUsageSeen(newestSequence(page))
      this.pruneLoadedPendingWakes(page, working)
      const providerSessionId =
        this.deps.launcher.providerConversationOf(plan.sessionId) ??
        this.runtime.state().providerSessionId
      this.runtime.update({
        homeWorkspaceKey: home.workspaceKey,
        engine: agent,
        ...(providerSessionId ? { providerSessionId } : {})
      })
      this.markUp('resumed')
    } else if (plan.kind === 'restart') {
      await this.runtime.relaunch.restart(plan.sessionId, 'crashed', owner)
    } else if (
      plan.kind !== 'resume' ||
      !(await this.runtime.relaunch.resume(plan.sessionId, plan.providerSessionId))
    ) {
      await this.runtime.relaunch.launchFresh('fresh', owner)
    }
    return { ...this.runtime.state() }
  }

  private rememberEngineSession(engine: string, sessionId: string): void {
    this.runtime.retired.add(sessionId)
    const conversation = this.deps.launcher.providerConversationOf(sessionId)
    this.runtime.update({
      engineSessions: withEngineSession(this.runtime.state(), engine, sessionId, conversation)
    })
  }

  markUp(how: string): void {
    this.runtime.update({ status: 'running', downReason: null })
    // an unmetered Mercury avatar takes no wakes, so held items go straight to you instead
    this.deps.presence?.setPresent(
      this.runtime.state().engine !== MERCURY_SUPERVISOR_AGENT ||
        this.deps.mercury?.unattendedReady?.() === true
    )
    this.runtime.log('up', { sessionId: this.runtime.state().sessionId, how })
  }

  private async isSessionBusy(sessionId: string | null): Promise<boolean> {
    if (this.runtime.launching() || this.runtime.turns.current() !== null) {
      return true
    }
    if (
      this.runtime.state().status === 'starting' ||
      this.runtime.state().status === 'refreshing'
    ) {
      return true
    }
    if (sessionId === null) {
      return this.runtime.hostTurns.hasQueuedWork()
    }
    const host = await this.runtime.host()
    if (this.loadedPendingWakeIds.size > 0) {
      const [page, working] = await Promise.all([
        readAvatarTail(host, sessionId),
        host.isWorking(sessionId)
      ])
      this.pruneLoadedPendingWakes(page, working)
    }
    return this.runtime.hostTurns.busy(host, sessionId)
  }

  private pruneLoadedPendingWakes(page: AvatarJournalPage, working: boolean): void {
    const pendingWakes = remainingAvatarWakes(
      this.loadedPendingWakeIds,
      this.runtime.state().pendingWakes,
      page,
      working
    )
    if (pendingWakes) {
      this.runtime.update({ pendingWakes })
    }
  }

  private resetForSwitch(): void {
    this.runtime.turns.reset()
    this.runtime.hostTurns.clear()
    this.loadedPendingWakeIds.clear()
    this.runtime.cancelTimer()
    this.deps.presence?.setPresent(false)
  }

  async goDown(reason: AvatarDownReason): Promise<void> {
    const { sessionId, status, downReason } = this.runtime.state()
    this.resetForSwitch()
    if (
      status === 'down' &&
      downReason === reason &&
      Object.keys(this.runtime.state().pendingWakes).length === 0 &&
      Object.keys(this.runtime.state().turnOriginsByTurnId).length === 0
    ) {
      return
    }
    this.runtime.update({
      status: 'down',
      downReason: reason,
      turnOriginsByTurnId: {},
      pendingWakes: {}
    })
    this.runtime.log('down', { sessionId, reason })
    if (sessionId) {
      await this.closeSession(sessionId)
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    try {
      await this.runtime.attachedHost()?.close(sessionId, 'evict')
    } catch (error) {
      this.runtime.warn('the avatar chat could not be stopped', {
        sessionId,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }
}
