import {
  AVATAR_REFRESH_AT_PERCENT,
  type AvatarDownReason,
  type AvatarLogKind,
  type AvatarRefreshReason,
  type AvatarSessionState,
  type AvatarTurnOriginRecord,
  type InboxBatch
} from '../../shared/avatar/avatar-types'
import type { AgentSessionTurnCompletionEvent } from '../../shared/agent-session-turn-completion-wire'
import { structuredAgentSessionTabId } from '../../shared/structured-agent-session-projection'
import type { AvatarSessionPort, AvatarTurnContext } from './avatar-gate'
import { isAvatarHomeLocation } from './avatar-home'
import { freshenInboxBatch } from './avatar-inbox'
import {
  avatarToolProfile,
  engineEligible,
  verifyAvatarTools,
  type AvatarToolProfile
} from './avatar-engine-launch'
import { avatarContextPercent, readAvatarTail } from './avatar-host-turns'
import type { AvatarLaunchBinding, AvatarLaunchRecord } from './avatar-launch-binding'
import { MERCURY_SUPERVISOR_AGENT } from '../../shared/mercury-profiles'
import {
  AVATAR_RUNTIME_CALLER_KEY,
  AVATAR_USAGE_RECHECK_MS,
  type AvatarRuntimeDeps,
  emptyAvatarSessionState,
  type AvatarSessionHost,
  type AvatarThread,
  unrefTimer
} from './avatar-runtime-ports'
import { AvatarHostTurnQueue } from './avatar-host-turn-queue'
import {
  avatarChatAgent,
  avatarSessionEngine,
  planAvatarStart,
  switchAvatarEngineWhenIdle,
  withEngineSession
} from './avatar-engine-plan'
import { AvatarSessionBriefing } from './avatar-session-briefing'
import { AvatarRelaunch } from './avatar-session-relaunch'
import { AvatarTurnTracker } from './avatar-turn-tracker'
import { newestSequence, usageLimitAfter } from './avatar-turn-reading'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The avatar's one Claude session on this desktop host: started, resumed after a crash within a
 * budget, refreshed at a turn boundary when its context fills, woken by the inbox, and taken down
 * when you turn it off or its account runs out. Implements the gate's view of the session.
 */
export class AvatarRuntime implements AvatarSessionPort {
  private current: AvatarSessionState
  private queue: Promise<unknown> = Promise.resolve()
  private startFlight: Promise<AvatarSessionState> | null = null
  private readonly turns: AvatarTurnTracker
  private readonly hostTurns: AvatarHostTurnQueue
  private readonly briefing: AvatarSessionBriefing
  private launching: string | null = null
  private readonly retired = new Set<string>()
  private usageSeen = 0
  private cancelUsageTimer: (() => void) | null = null
  private attachedHost: AvatarSessionHost | null = null
  private detachHost: (() => void) | null = null
  private stopDeathWatch: (() => void) | null = null

  private readonly relaunch: AvatarRelaunch

  constructor(private readonly deps: AvatarRuntimeDeps) {
    const loaded = deps.stateFile.load()
    // a turn never outlives the process that tracked it
    this.current = { ...(loaded ?? emptyAvatarSessionState(this.now())), turnOriginsByTurnId: {} }
    this.briefing = new AvatarSessionBriefing({
      stores: deps.stores,
      visibleRules: deps.visibleRules,
      seen: () => this.current.rulesRevision,
      setSeen: (rulesRevision) => this.update({ rulesRevision }),
      now: () => this.now()
    })
    this.turns = new AvatarTurnTracker({
      sessionId: () => this.current.sessionId,
      host: () => this.attachedHost,
      pendingWakes: () => this.current.pendingWakes,
      record: (turnId, origin, pendingWakes) => {
        this.update({
          pendingWakes,
          turnOriginsByTurnId: { ...this.current.turnOriginsByTurnId, [turnId]: origin }
        })
        this.steerRulesUpdate(origin)
      },
      inboxItems: (states) => deps.stores.inbox.listByState(states),
      warn: (message, fields) => this.warn(message, fields)
    })
    this.hostTurns = new AvatarHostTurnQueue({
      status: () => this.current.status,
      setStatus: (status) => this.update({ status }),
      pendingWakes: () => this.current.pendingWakes,
      setPendingWakes: (pendingWakes) => this.update({ pendingWakes }),
      refreshSeed: () => this.briefing.seed('refresh'),
      rules: this.briefing,
      freshen: (batch) => freshenInboxBatch(batch, deps.stores.inbox),
      log: (kind, body) => this.log(kind, body),
      warn: (message, fields) => this.warn(message, fields),
      now: () => this.now()
    })
    this.relaunch = new AvatarRelaunch({
      deps,
      state: () => this.current,
      update: (patch) => this.update(patch),
      retire: (sessionId) => this.retired.add(sessionId),
      setLaunching: (sessionId) => (this.launching = sessionId),
      resetTurns: (expectSeed) => {
        this.turns.reset()
        if (expectSeed) {
          this.turns.expectLaunchSeed()
        }
        this.usageSeen = 0
      },
      seed: (mode) => this.briefing.seed(mode),
      markUp: (how) => this.markUp(how),
      goDown: (reason) => this.goDown(reason),
      warn: (message, fields) => this.warn(message, fields),
      now: () => this.now()
    })
  }

  state(): AvatarSessionState {
    return { ...this.current }
  }

  currentSessionId(): string | null {
    return this.current.status === 'down' ? null : this.current.sessionId
  }

  currentTurn(): AvatarTurnContext | null {
    return this.turns.current()
  }

  /** What the Claude launch path, the permission gate and the init probe ask of the avatar. */
  launchBinding(): AvatarLaunchBinding {
    return {
      profileFor: (record) => this.profileFor(record),
      isAvatarSession: (sessionId) => this.isAvatarSession(sessionId),
      observeInit: (sessionId, tools) => this.observeInit(sessionId, tools)
    }
  }

  /** The session the avatar runs now, or the one a start or resume is bringing up; never one it
   *  replaced. Mercury binds a chat's tools while it opens, before a resume makes it current. */
  isLiveSession(sessionId: string): boolean {
    return sessionId === this.currentSessionId() || sessionId === this.launching
  }

  /** The current session, the replacement a resume is launching, or one the avatar replaced. */
  isAvatarSession(sessionId: string): boolean {
    return (
      sessionId === this.current.sessionId ||
      sessionId === this.launching ||
      this.retired.has(sessionId)
    )
  }

  /** Idempotent: brings the session up when the avatar is on, and reports why when it can't. */
  start(): Promise<AvatarSessionState> {
    this.startFlight ??= this.serialized(() => this.startNow(false)).finally(() => {
      this.startFlight = null
    })
    return this.startFlight
  }

  /** Your switch: saves the setting, then starts or stops the session to match. */
  async setEnabled(enabled: boolean): Promise<void> {
    this.deps.setEnabledSetting(enabled)
    await this.reconcile(true)
  }

  /** You chose another engine: `write` records it once no turn runs or waits, and this chat stays
   *  readable as that engine's last one. False changed nothing; `stopRunning` doesn't wait. */
  async switchEngineWhenIdle(write: () => void, stopRunning: boolean): Promise<boolean> {
    const switched = await this.serialized(() =>
      switchAvatarEngineWhenIdle(this.current, write, stopRunning, {
        busy: async (id) =>
          this.turns.current() !== null || this.hostTurns.busy(await this.host(), id),
        retire: async (engine, id) => {
          this.rememberEngineSession(engine, id)
          await this.closeSession(id)
        },
        down: () => this.update({ status: 'down', downReason: 'disabled' })
      })
    )
    if (switched) {
      await this.reconcile(true)
    }
    return switched
  }

  /**
   * Brings the session in line with the setting; also run when settings change elsewhere. Only
   * your own switch passes `owner`, the one start a Mercury avatar takes without a metered budget.
   */
  async reconcile(owner = false): Promise<void> {
    if (this.deps.isDesktopHost && this.deps.settings().enabled) {
      // an owner start never joins a start already in flight, which was decided without you
      await (owner ? this.serialized(() => this.startNow(true)) : this.start())
      return
    }
    await this.serialized(() => this.goDown('disabled'))
  }

  /** Clears the chat's context and seeds it again from Quirky's state, at the next turn boundary. */
  async refresh(reason: AvatarRefreshReason): Promise<void> {
    if (reason === 'engine-fallback' || reason === 'engine-return' || this.onMercury()) {
      return
    }
    this.hostTurns.oweRefresh(reason)
    await this.serialized(async () => {
      const sessionId = this.current.sessionId
      if (!sessionId || this.current.status !== 'running') {
        return
      }
      const host = await this.host()
      if (!(await host.isWorking(sessionId))) {
        await this.hostTurns.refresh(host, sessionId)
      }
    })
  }

  /**
   * Queues an inbox batch; it goes to the chat as one host turn once the session is idle, holding
   * only the items still held then. False when the avatar is down and nothing was queued.
   */
  wake(batch: InboxBatch): boolean {
    // a wake is a turn nobody sent, so a Mercury avatar takes one only within metered limits
    if (this.current.status === 'down' || this.unmeteredMercury()) {
      return false
    }
    this.turns.rememberBatch(batch)
    this.hostTurns.enqueue(batch)
    void this.serialized(async () => {
      const sessionId = this.current.sessionId
      if (sessionId) {
        await this.hostTurns.flush(await this.host(), sessionId)
      }
    }).catch((error: unknown) => this.warn('a wake could not be sent', { error: errorText(error) }))
    return true
  }

  /**
   * Your actions, sent into the turn the avatar is running now through the host's steer path.
   * False when no turn is running or the host refused, so they wait for the next wake instead.
   */
  async steerUserActions(userActions: InboxBatch['userActions']): Promise<boolean> {
    const sessionId = this.current.sessionId
    if (
      !sessionId ||
      this.current.status !== 'running' ||
      this.turns.current() === null ||
      this.onMercury()
    ) {
      return false
    }
    return this.hostTurns.steerUserActions(await this.host(), sessionId, userActions)
  }

  /** Where your client opens the avatar's chat, or null while it has none. */
  async thread(): Promise<AvatarThread | null> {
    const { sessionId, homeWorkspaceKey, tabId } = this.current
    if (!sessionId || !homeWorkspaceKey || this.current.status === 'down') {
      return null
    }
    const worktreeId = await this.deps.launcher.worktreeIdOf(homeWorkspaceKey)
    return { sessionId, tabId: tabId ?? structuredAgentSessionTabId(sessionId), worktreeId }
  }

  /** A structured host was (re)installed: a new host has none of the old one's subscribers. */
  hostInstalled(): void {
    if (this.attachedHost === null || this.current.status === 'down') {
      return
    }
    void this.serialized(() => this.host()).catch((error: unknown) =>
      this.warn('the avatar could not watch the new host', { error: errorText(error) })
    )
  }

  /** Stops watching the host and clears timers; the session itself is left as it is. */
  dispose(): void {
    this.detachHost?.()
    this.detachHost = null
    this.attachedHost = null
    this.stopDeathWatch?.()
    this.stopDeathWatch = null
    this.cancelUsageTimer?.()
    this.cancelUsageTimer = null
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task)
    this.queue = run.catch(() => undefined)
    return run
  }

  private update(patch: Partial<AvatarSessionState>): void {
    this.current = { ...this.current, ...patch, updatedAt: this.now() }
    try {
      this.deps.stateFile.save(this.current)
    } catch (error) {
      this.warn('the avatar session state could not be saved', { error: errorText(error) })
    }
  }

  private log(kind: AvatarLogKind, body: Record<string, unknown>): void {
    try {
      this.deps.stores.log.append({ kind, target: null, body })
    } catch (error) {
      this.warn('an avatar log entry could not be written', { kind, error: errorText(error) })
    }
    this.deps.logger?.info(`[avatar] ${kind}`, body)
  }

  private warn(message: string, fields: Record<string, unknown>): void {
    if (this.deps.logger) {
      this.deps.logger.warn(`[avatar] ${message}`, fields)
    } else {
      console.warn(`[avatar] ${message}`, fields)
    }
  }

  /** Your turn goes straight to the chat, so a rules change since the last turn is steered into it. */
  private steerRulesUpdate(turn: AvatarTurnOriginRecord): void {
    const sessionId = this.current.sessionId
    if (sessionId && turn.origin === 'user') {
      void this.host()
        .then((host) => this.hostTurns.steerRulesUpdate(host, sessionId))
        .catch((error: unknown) =>
          this.warn('a rules update could not be steered', { error: errorText(error) })
        )
    }
  }

  private profileFor(record: AvatarLaunchRecord): AvatarToolProfile | null {
    const live = record.sessionId === this.current.sessionId || record.sessionId === this.launching
    if (live && !this.retired.has(record.sessionId)) {
      if (!this.deps.settings().enabled) {
        throw new Error('The avatar is off, so its chat cannot run.')
      }
      return avatarToolProfile(record.sessionId, this.deps.gate)
    }
    if (
      this.retired.has(record.sessionId) ||
      isAvatarHomeLocation(this.current.homeWorkspaceKey, record.location)
    ) {
      throw new Error("This chat is in the avatar's home, where only the avatar runs.")
    }
    return null
  }

  private async host(): Promise<AvatarSessionHost> {
    const host = await this.deps.host()
    if (this.attachedHost !== host) {
      this.detachHost?.()
      const stopStatus = host.subscribeStatus({
        id: AVATAR_RUNTIME_CALLER_KEY,
        emit: (event) => this.turns.onStatus(event)
      })
      const stopCompletions = host.subscribeTurnCompletions({
        id: AVATAR_RUNTIME_CALLER_KEY,
        emit: (event) => this.onCompletion(event)
      })
      this.detachHost = () => {
        stopStatus()
        stopCompletions()
      }
      this.attachedHost = host
    }
    return host
  }

  private async startNow(owner: boolean): Promise<AvatarSessionState> {
    const settings = this.deps.settings()
    if (!this.deps.isDesktopHost || !settings.enabled) {
      await this.goDown('disabled')
      return this.state()
    }
    const agent = avatarChatAgent(this.deps.mercury)
    const plan = planAvatarStart({
      state: this.current,
      agent,
      attached: this.attachedHost !== null,
      claudeEligible: engineEligible(settings.engine.agent),
      mercuryBlock: agent === 'claude' ? null : (this.deps.mercury?.blocked() ?? null),
      health: (id) => this.deps.launcher.sessionHealth(id),
      ownerStart: owner,
      mercuryUnattended: this.deps.mercury?.unattendedReady?.() === true
    })
    if (plan.kind === 'keep') {
      return this.state()
    }
    if (plan.kind === 'down') {
      await this.goDown('no-eligible-engine')
      return this.state()
    }
    this.stopDeathWatch ??= await this.deps.launcher.onDeath((died) => this.onDeath(died))
    const host = await this.host()
    const { sessionId } = this.current
    const engine = avatarSessionEngine(this.current)
    if (sessionId && engine !== agent) {
      this.rememberEngineSession(engine, sessionId)
    }
    if (plan.kind === 'attach') {
      const home = await this.deps.launcher.ensureHome()
      this.usageSeen = newestSequence(await readAvatarTail(host, plan.sessionId))
      this.update({ homeWorkspaceKey: home.workspaceKey, engine: agent })
      this.markUp('resumed')
    } else if (plan.kind === 'restart') {
      await this.relaunch.restart(plan.sessionId, 'crashed', owner)
    } else if (
      plan.kind !== 'resume' ||
      !(await this.relaunch.resume(plan.sessionId, plan.providerSessionId))
    ) {
      await this.relaunch.launchFresh('fresh', owner)
    }
    return this.state()
  }

  private onMercury(): boolean {
    return this.current.engine === MERCURY_SUPERVISOR_AGENT
  }

  /** On Mercury without the metering, opt-in and limit that let it act on its own. */
  private unmeteredMercury(): boolean {
    return this.onMercury() && this.deps.mercury?.unattendedReady?.() !== true
  }

  private rememberEngineSession(engine: string, sessionId: string): void {
    this.retired.add(sessionId)
    const conversation = this.deps.launcher.providerConversationOf(sessionId)
    this.update({
      engineSessions: withEngineSession(this.current, engine, sessionId, conversation)
    })
  }

  private markUp(how: string): void {
    this.update({ status: 'running', downReason: null })
    // an unmetered Mercury avatar takes no wakes, so held items go straight to you instead
    this.deps.presence?.setPresent(!this.unmeteredMercury())
    this.log('up', { sessionId: this.current.sessionId, how })
  }

  /** Down: stop the session and release presence, so every held item is delivered to you directly. */
  private async goDown(reason: AvatarDownReason): Promise<void> {
    const { sessionId, status, downReason } = this.current
    this.turns.reset()
    this.hostTurns.clear()
    this.cancelUsageTimer?.()
    this.cancelUsageTimer = null
    this.deps.presence?.setPresent(false)
    if (status === 'down' && downReason === reason) {
      return
    }
    this.update({ status: 'down', downReason: reason })
    this.log('down', { sessionId, reason })
    if (sessionId) {
      await this.closeSession(sessionId)
    }
  }

  private async closeSession(sessionId: string): Promise<void> {
    try {
      await this.attachedHost?.close(sessionId, 'evict')
    } catch (error) {
      this.warn('the avatar chat could not be stopped', { sessionId, error: errorText(error) })
    }
  }

  private onDeath(sessionId: string): void {
    if (
      sessionId !== this.current.sessionId ||
      this.current.status === 'down' ||
      this.deps.launcher.sessionHealth(sessionId) !== 'crashed'
    ) {
      return
    }
    void this.serialized(() => this.relaunch.crashed(sessionId, 'died')).catch((error: unknown) =>
      this.warn('the avatar could not be restarted', { sessionId, error: errorText(error) })
    )
  }

  /** The init probe: only the one `quirky` tool, or the session is closed and counts as a crash. */
  private observeInit(sessionId: string, tools: unknown): void {
    if (sessionId !== this.current.sessionId) {
      return
    }
    const verdict = verifyAvatarTools(tools)
    if (verdict.ok) {
      if (this.current.status === 'starting') {
        this.markUp('started')
      }
      return
    }
    this.log('engine-rejected', { sessionId, extra: verdict.extra, missing: verdict.missing })
    void this.serialized(async () => {
      await this.closeSession(sessionId)
      await this.relaunch.crashed(sessionId, 'engine-rejected')
    }).catch((error: unknown) =>
      this.warn('the rejected avatar could not be replaced', { error: errorText(error) })
    )
  }

  private onCompletion(event: AgentSessionTurnCompletionEvent): void {
    const sessionId = this.current.sessionId
    if (event.type !== 'completion' || event.completion.sessionId !== sessionId) {
      return
    }
    const { turnId } = event.completion
    this.turns.ended(turnId)
    this.deps.gate.endTurn(turnId)
    if (turnId in this.current.turnOriginsByTurnId) {
      const { [turnId]: _ended, ...rest } = this.current.turnOriginsByTurnId
      this.update({ turnOriginsByTurnId: rest })
    }
    void this.serialized(() => this.atBoundary(sessionId)).catch((error: unknown) =>
      this.warn('the avatar turn boundary failed', { sessionId, error: errorText(error) })
    )
  }

  /** After each turn: usage exhaustion first, then a refresh owed or due, then one queued host turn. */
  private async atBoundary(sessionId: string): Promise<void> {
    if (
      sessionId !== this.current.sessionId ||
      this.current.status !== 'running' ||
      this.unmeteredMercury()
    ) {
      return
    }
    const host = await this.host()
    if (this.onMercury()) {
      // Mercury reports no usage window or context use, and refresh is Claude's /clear
      return this.hostTurns.flush(host, sessionId)
    }
    const page = await readAvatarTail(host, sessionId)
    const usage = usageLimitAfter(page, this.usageSeen)
    this.usageSeen = Math.max(this.usageSeen, newestSequence(page))
    if (usage) {
      await this.usageDown(usage.resetsAt)
      return
    }
    if (
      !this.hostTurns.owesRefresh() &&
      (await avatarContextPercent(host, sessionId, (message, fields) =>
        this.warn(message, fields)
      )) >= AVATAR_REFRESH_AT_PERCENT
    ) {
      this.hostTurns.oweRefresh('context-full')
    }
    await this.hostTurns.refresh(host, sessionId)
    await this.hostTurns.flush(host, sessionId)
  }

  private async usageDown(resetsAt: number | null): Promise<void> {
    await this.goDown('usage')
    const delay = resetsAt === null ? AVATAR_USAGE_RECHECK_MS : Math.max(resetsAt - this.now(), 0)
    const setTimer = this.deps.setTimer ?? unrefTimer
    this.cancelUsageTimer = setTimer(() => {
      this.cancelUsageTimer = null
      void this.serialized(async () => {
        if (this.current.downReason === 'usage' && this.deps.settings().enabled) {
          this.markUp('usage-reset')
        }
      })
    }, delay)
  }
}
