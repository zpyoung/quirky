import type { AvatarDownReason, AvatarSessionState } from '../../shared/avatar/avatar-types'
import { MERCURY_SUPERVISOR_AGENT } from '../../shared/mercury-profiles'
import { avatarChatAgent } from './avatar-engine-plan'
import {
  AVATAR_MAX_RESTARTS,
  AVATAR_RESTART_WINDOW_MS,
  type AvatarRuntimeDeps
} from './avatar-runtime-ports'

/** What starting the avatar's chat again needs of the runtime that owns its state. */
export type AvatarRelaunchHost = {
  deps: Pick<AvatarRuntimeDeps, 'launcher' | 'mercury' | 'settings'>
  state(): AvatarSessionState
  update(patch: Partial<AvatarSessionState>): void
  /** The session was replaced; it stays readable and never runs again. */
  retire(sessionId: string): void
  /** Re-admits a previously retired Mercury session for explicit native resume. */
  unretire?(sessionId: string): void
  setLaunching(sessionId: string | null): void
  /** Forgets turns of the replaced session; `expectSeed` when the new one opens with the seed. */
  resetTurns(expectSeed: boolean): void
  seed(mode: 'fresh' | 'restart', previousSessionId?: string | null): Promise<string>
  markUp(how: string): void
  goDown(reason: AvatarDownReason): Promise<void>
  warn(message: string, fields: Record<string, unknown>): void
  now(): number
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Starts the avatar's chat fresh, restarts it within its budget, or resumes its conversation. */
export class AvatarRelaunch {
  constructor(private readonly host: AvatarRelaunchHost) {}

  /** `owner` only for the start your own switch asked for; every other launch is Quirky's work. */
  async launchFresh(
    mode: 'fresh' | 'restart',
    owner: boolean,
    sourceSessionId?: string | null
  ): Promise<void> {
    const home = await this.host.deps.launcher.ensureHome()
    const previous = this.host.state().sessionId
    const continuitySessionId =
      mode === 'fresh' ? null : sourceSessionId === undefined ? previous : sourceSessionId
    if (previous) {
      this.host.retire(previous)
    }
    const agent = avatarChatAgent(this.host.deps.mercury)
    const sessionId = this.host.deps.launcher.mintSessionId(agent)
    this.host.update({
      status: 'starting',
      downReason: null,
      sessionId,
      providerSessionId: null,
      tabId: null,
      homeWorkspaceKey: home.workspaceKey,
      engine: agent,
      turnOriginsByTurnId: {},
      pendingWakes: {}
    })
    this.host.resetTurns(true)
    try {
      const { tabId } = await this.host.deps.launcher.launch({
        home,
        sessionId,
        prompt: await this.host.seed(mode, continuitySessionId),
        model: agent === 'claude' ? this.host.deps.settings().engine.model : null,
        agent,
        origin: owner
          ? { kind: 'owner' }
          : {
              kind: 'unattended',
              actor: 'avatar',
              reason: mode,
              assignmentId: null,
              budgetRef: null
            }
      })
      this.host.update({ tabId })
      // Mercury reports no init frame; its execution policy was bound before the seed ran
      if (agent !== 'claude' && this.host.state().status === 'starting') {
        this.host.markUp('started')
      }
    } catch (error) {
      this.host.warn('the avatar could not start', { sessionId, error: errorText(error) })
      await this.crashed(sessionId, 'launch-failed', continuitySessionId)
    }
  }

  /** A launch error, a failed probe or a death: within the budget it restarts, past it the avatar goes down. */
  async crashed(sessionId: string, reason: string, sourceSessionId?: string | null): Promise<void> {
    if (sessionId !== this.host.state().sessionId || this.host.state().status === 'down') {
      return
    }
    await this.restart(sessionId, reason, false, sourceSessionId)
  }

  async restart(
    sessionId: string,
    reason: string,
    owner: boolean,
    sourceSessionId?: string | null
  ): Promise<void> {
    // a restart nobody asked for runs only under a metered unattended budget
    if (
      this.host.state().engine === MERCURY_SUPERVISOR_AGENT &&
      !owner &&
      this.host.deps.mercury?.unattendedReady?.() !== true
    ) {
      await this.host.goDown('crashed')
      return
    }
    // The owner's attempt is not an automatic retry. If it fails, crashed() re-enters
    // without owner authority and every subsequent retry is metered as usual.
    if (!owner) {
      const now = this.host.now()
      const recent = this.host.state().restarts.filter((at) => now - at < AVATAR_RESTART_WINDOW_MS)
      if (recent.length >= AVATAR_MAX_RESTARTS) {
        this.host.update({ restarts: recent })
        await this.host.goDown('restart-budget')
        return
      }
      this.host.update({ restarts: [...recent, now] })
    }
    // a session the probe rejected or that never started is replaced, never continued
    const providerSessionId =
      reason === 'died' || reason === 'crashed'
        ? this.host.deps.launcher.providerConversationOf(sessionId)
        : null
    if (providerSessionId && (await this.resume(sessionId, providerSessionId))) {
      return
    }
    await this.launchFresh('restart', owner, sourceSessionId)
  }

  async resume(sessionId: string, providerSessionId: string): Promise<boolean> {
    const home = await this.host.deps.launcher.ensureHome()
    const agent = avatarChatAgent(this.host.deps.mercury)
    if (agent === MERCURY_SUPERVISOR_AGENT) {
      const health = this.host.deps.launcher.sessionHealth(sessionId)
      const recorded = this.host.deps.launcher.providerConversationOf(sessionId)
      if (health === 'missing' || !recorded || recorded !== providerSessionId) {
        return false
      }
      this.host.unretire?.(sessionId)
      this.host.update({
        sessionId,
        providerSessionId,
        homeWorkspaceKey: home.workspaceKey,
        engine: agent,
        turnOriginsByTurnId: {},
        pendingWakes: {}
      })
      this.host.resetTurns(false)
      this.host.markUp('resumed')
      return true
    }
    const next = this.host.deps.launcher.mintSessionId(agent)
    this.host.setLaunching(next)
    try {
      await this.host.deps.launcher.resume({
        home,
        sessionId: next,
        providerSessionId,
        model: this.host.deps.settings().engine.model,
        agent
      })
    } catch (error) {
      this.host.warn('the avatar could not resume', { sessionId, error: errorText(error) })
      return false
    } finally {
      this.host.setLaunching(null)
    }
    this.host.retire(sessionId)
    this.host.update({
      sessionId: next,
      providerSessionId,
      tabId: null,
      homeWorkspaceKey: home.workspaceKey,
      engine: agent,
      turnOriginsByTurnId: {},
      pendingWakes: {}
    })
    this.host.resetTurns(false)
    this.host.markUp('resumed')
    return true
  }
}
