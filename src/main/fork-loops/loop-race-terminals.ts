import { ineligibleText } from '../../shared/fork-loops/loop-agent-eligibility'
import { memberLaunchOverrides, modeLike } from '../../shared/fork-loops/loop-agent-permission'
import type { RaceBinding } from '../../shared/fork-loops/loop-race'
import { RACE_WORKER_REASONS } from '../../shared/fork-loops/loop-race-reasons'
import type { RaceApproach } from '../../shared/fork-loops/loop-race-config'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { launchAgentInNewTab } from './agent-session-relaunch'
import { loopAgentMembers, ownPermission, type AgentHostSources } from './loop-agent-host-facts'
import { backgroundAgentLauncher } from './loop-agent-launch'
import {
  abortableSleep,
  awaitLaunchedAgent,
  DEFAULT_POLL_MS,
  interruptAgentTurn,
  LoopAgentAwaitingUserError,
  LoopUserInputDuringSendError,
  observeUntilSettled,
  sendAgentPrompt
} from './loop-agent-session'
import { sourceKeyOf } from './loop-attempt-spending'
import type { StoredLoop } from './loop-database'
import type { LoopDriverDeps, LoopDriverRuntime, PaneRef } from './loop-driver-types'
import { isUserTyping, readAgentActivity } from './loop-pane-activity'
import type { RaceSession, RaceSessions } from './loop-race-sessions'
import { stopAgentProcess } from './loop-turn-limit'
import { sessionCostOf } from './loop-usage'

export type RaceTerminalRuntime = LoopDriverRuntime &
  Pick<QuirkyRuntimeService, 'closeTerminalsForWorktree'> & {
    listTerminals(
      worktreeSelector: string,
      limit: number,
      options: { requireFreshPtyLiveness: true }
    ): Promise<{ terminals: { handle: string; ptyId: string | null }[] }>
  }

type RaceTerminalDeps = Pick<
  LoopDriverDeps,
  'observer' | 'inputAttribution' | 'sleep' | 'pollMs'
> & {
  runtime: RaceTerminalRuntime
  tools: Pick<LoopDriverDeps['tools'], 'readSession' | 'readSessionUsage'>
  hostSources: AgentHostSources
  now(): number
}

/** `person` uses the terminal, while a `question` is one the agent asked them. */
type WaitCause = 'question' | 'person' | 'host'

/** The time in which an agent could do nothing: a person had to answer, or its host was away. */
class WaitedTime {
  private readonly causes = new Set<WaitCause>()
  private since = 0
  private total = 0

  constructor(
    private readonly now: () => number,
    private readonly onAsking: (isAsking: boolean) => void
  ) {}

  start(cause: WaitCause): void {
    if (this.causes.size === 0) {
      this.since = this.now()
    }
    if (cause === 'question' && !this.causes.has(cause)) {
      this.onAsking(true)
    }
    this.causes.add(cause)
  }

  end(cause: WaitCause): void {
    if (!this.causes.delete(cause)) {
      return
    }
    if (this.causes.size === 0) {
      this.total += this.now() - this.since
    }
    if (cause === 'question') {
      this.onAsking(false)
    }
  }

  ms(): number {
    return this.total + (this.causes.size > 0 ? this.now() - this.since : 0)
  }

  /** The listeners that everything which follows a terminal takes. */
  watch() {
    return {
      onBlocked: () => this.start('question'),
      onUnblocked: () => this.end('question'),
      onNeedsYou: () => this.start('question'),
      onResumed: () => this.end('question'),
      onHoldStart: () => this.start('host'),
      onHoldEnd: () => this.end('host'),
      onPhase: () => undefined
    }
  }
}

class RaceTerminal implements RaceSession {
  private knownSession: string | null = null
  private sentAt = 0

  constructor(
    private readonly deps: RaceTerminalDeps,
    private readonly pane: PaneRef,
    private readonly waited: WaitedTime,
    private readonly launched: Omit<RaceBinding, 'sessionId'>
  ) {}

  get binding(): RaceBinding {
    return { ...this.launched, sessionId: this.sessionId() }
  }

  async send(compose: () => Promise<string>, signal: AbortSignal): Promise<void> {
    const { runtime, inputAttribution, now, sleep = abortableSleep, pollMs } = this.deps
    const { paneKey } = this.launched
    try {
      while (!signal.aborted) {
        const at = now()
        const activity = readAgentActivity(this.deps, paneKey)
        if (activity === 'idle' && !isUserTyping(this.deps, paneKey)) {
          try {
            const prompt = await compose()
            if (signal.aborted) {
              break
            }
            this.sentAt = now()
            return await sendAgentPrompt(runtime, inputAttribution, this.pane, prompt, now, at)
          } catch (error) {
            if (error instanceof LoopAgentAwaitingUserError) {
              this.waited.start('question')
            } else if (!(error instanceof LoopUserInputDuringSendError)) {
              throw error
            }
          }
        }
        if (activity !== 'working') {
          this.waited.start('person')
        }
        await sleep(pollMs ?? DEFAULT_POLL_MS, signal)
      }
      throw new Error('it was stopped before it got its prompt')
    } finally {
      this.waited.end('question')
      this.waited.end('person')
    }
  }

  async observe(signal: AbortSignal) {
    const { runtime, observer, sleep, pollMs } = this.deps
    try {
      return await observeUntilSettled({
        ...this.waited.watch(),
        runtime,
        observer,
        pane: this.pane,
        paneKey: () => this.launched.paneKey,
        sentAt: this.sentAt,
        signal,
        ...(sleep ? { sleep } : {}),
        ...(pollMs === undefined ? {} : { pollMs })
      })
    } finally {
      this.waited.end('question')
      this.waited.end('host')
    }
  }

  interrupt(): Promise<void> {
    const { runtime, inputAttribution, now } = this.deps
    return interruptAgentTurn(runtime, inputAttribution, this.pane.handle, now)
  }

  async stop(): Promise<boolean> {
    // a closed terminal no longer says which session it ran
    this.sessionId()
    return stopAgentProcess(this.deps.runtime, this.pane, this.deps.sleep)
  }

  waitedMs(): number {
    return this.waited.ms()
  }

  sessionId(): string | null {
    const { paneKey, worktreeId, agent } = this.launched
    this.knownSession ??= this.deps.tools.readSession?.(paneKey, worktreeId, agent) ?? null
    return this.knownSession
  }

  async readUsage() {
    const { worktreeId, agent } = this.launched
    const sessionId = this.sessionId()
    const totals =
      sessionId && (await this.deps.tools.readSessionUsage?.(sessionId, worktreeId, agent))
    if (!sessionId || !totals) {
      return null
    }
    const { costUsd, isPartial } = sessionCostOf(totals)
    return costUsd === null
      ? null
      : { sourceKey: sourceKeyOf(agent, sessionId), costUsd, isPartial }
  }
}

/** The agents of a race in terminals of their own, which no window has to show. */
export function createRaceTerminals(deps: RaceTerminalDeps): RaceSessions {
  const { runtime, hostSources, now, sleep, pollMs } = deps

  /** The approach as a member of the loop's agents, so it may never do more than the loop's own. */
  const memberFor = async (loop: StoredLoop, { agent, model, effort }: RaceApproach) => {
    const own = { agent: loop.agent, permission: ownPermission(loop, hostSources.settings()) }
    const permissionMode = modeLike(own, agent)
    const member = {
      id: 'worker',
      agent,
      ...(model === null ? {} : { model }),
      ...(effort === null ? {} : { effort }),
      ...(permissionMode === undefined ? {} : { permissionMode })
    }
    const [, view] = await loopAgentMembers(loop, { pool: [member] }, hostSources, {
      record: null,
      now: now()
    })
    return {
      refusal: view ? ineligibleText(view.eligibility) : 'this host knows nothing about it',
      launchOverrides: memberLaunchOverrides(member, view?.permission ?? null)
    }
  }

  return {
    refusal: async (loop, approach) => (await memberFor(loop, approach)).refusal,
    open: async ({ loop, approach, worktreeId, title, env, signal, onAsking }) => {
      const { agent, model, effort } = approach
      const { refusal, launchOverrides } = await memberFor(loop, approach)
      if (refusal !== null) {
        throw new Error(refusal)
      }
      signal.throwIfAborted()
      const { handle, ptyId, paneKey } = await launchAgentInNewTab(
        {
          launchAgentTerminal: backgroundAgentLauncher(runtime, env),
          closeTerminalTab: runtime.closeTerminalTab?.bind(runtime)
        },
        { worktreeId, agent, title, launchOverrides }
      )
      const waited = new WaitedTime(now, onAsking)
      const pane = { handle, ptyId }
      const readiness = await awaitLaunchedAgent({
        ...waited.watch(),
        runtime,
        agent,
        pane,
        signal,
        now,
        ...(sleep ? { sleep } : {}),
        ...(pollMs === undefined ? {} : { pollMs })
      }).catch((error: unknown) => {
        void runtime.closeTerminalTab?.(handle).catch(() => undefined)
        throw error
      })
      if (readiness !== 'ready') {
        await stopAgentProcess(runtime, pane, sleep)
        throw new Error(
          readiness === 'crashed'
            ? RACE_WORKER_REASONS['agent-ended-early']
            : 'it was stopped while starting'
        )
      }
      return new RaceTerminal(deps, pane, waited, {
        agent,
        model,
        effort,
        worktreeId,
        paneKey,
        ptyId
      })
    },
    closeIn: async (worktreeId, ran) => {
      const selector = `id:${worktreeId}`
      await runtime.closeTerminalsForWorktree(selector).catch((error: unknown) => {
        console.warn('[loops] could not close the terminals of a race worktree:', error)
      })
      // asked anew, because after a restart the host may not have heard of them yet
      const { terminals } = await runtime.listTerminals(selector, Number.MAX_SAFE_INTEGER, {
        requireFreshPtyLiveness: true
      })
      const verdict = ran?.ptyId ? runtime.getPtyLivenessVerdict?.(ran.ptyId)?.status : undefined
      return terminals.length === 0 && verdict !== 'live' && verdict !== 'unverifiable'
    },
    endLeftBehind: async ({ worktreeId, ptyId }) => {
      if (!ptyId) {
        return false
      }
      const { terminals } = await runtime.listTerminals(
        `id:${worktreeId}`,
        Number.MAX_SAFE_INTEGER,
        { requireFreshPtyLiveness: true }
      )
      const left = terminals.find((terminal) => terminal.ptyId === ptyId)
      if (left) {
        return stopAgentProcess(runtime, { handle: left.handle, ptyId }, sleep)
      }
      const verdict = runtime.getPtyLivenessVerdict?.(ptyId)?.status
      return verdict !== 'live' && verdict !== 'unverifiable'
    }
  }
}
