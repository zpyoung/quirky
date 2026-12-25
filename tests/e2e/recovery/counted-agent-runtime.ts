import { z } from 'zod'
import type {
  PluginChatSession,
  PluginLaunchOutcome,
  PluginSessionCallResult,
  PluginSessionRuntime
} from '../../../src/main/plugins/plugin-session-runtime'
import type { AgentLaunchResult } from '../../../src/shared/agent-launch-intent'
import type { ExitBoundaries } from './exit-boundaries'

const launch = z.object({
  operationId: z.string(),
  agent: z.string(),
  target: z.object({ worktree: z.string() }),
  prompt: z.object({ text: z.string() }).optional(),
  surface: z.string().optional(),
  sessionOptions: z.object({ permissionMode: z.string().optional() }).optional()
})
const send = z.object({ id: z.string(), text: z.string() })

/** What the provider was asked to start. */
export type CountedLaunch = {
  agent: string
  workspaceId: string
  prompt: string | null
  surface: string | null
  permissionMode: string | null
}

type LaunchRow = { settled: boolean; sessionId: string }

function launchResult(sessionId: string, worktreeId: string): AgentLaunchResult {
  return {
    outcome: { kind: 'structured', sessionId, handle: sessionId },
    worktreeId,
    receipt: { mode: 'structured', preferred: 'structured', reason: 'requested', detail: '.' }
  }
}

/**
 * The one external boundary the fixtures replace. It starts no agent: it counts what a provider
 * would have been asked to do, and keeps the launch ledger's rule from `agent-launch-replay.ts`:
 * an id is claimed before the effect, and a claimed id with no recorded outcome answers unknown.
 * Sends follow `agent-send.ts` the same way.
 * It outlives every simulated restart, as agents and the ledger on disk do.
 */
export class CountedAgentRuntime implements PluginSessionRuntime {
  readonly sessions = new Map<string, PluginChatSession>()
  /** One for each session that was started, oldest first. */
  readonly started: CountedLaunch[] = []
  readonly sends: { sessionId: string; text: string }[] = []
  /** The prompt each session was launched with, by session id. */
  readonly launchPrompts = new Map<string, string>()
  /** Requests that reached the provider boundary, whether or not they started anything. */
  launchRequests = 0
  sendRequests = 0
  private readonly launches = new Map<string, LaunchRow>()
  private readonly sent = new Map<string, 'pending' | 'sent'>()

  constructor(
    private readonly name: string,
    private readonly boundaries: ExitBoundaries
  ) {}

  /** What the agent's own journal proves reaches the ledger late, after the caller gave up. */
  deliverLaunchEvidence(): void {
    for (const row of this.launches.values()) {
      row.settled = true
    }
  }

  async call(method: string, raw: unknown, requestId?: string): Promise<PluginSessionCallResult> {
    switch (method) {
      case 'agent.launchReplay':
        return this.launch(launch.parse(raw))
      case 'agent.send':
        return this.send(send.parse(raw), requestId ?? '')
      case 'preflight.detectAgents':
        return { ok: true, result: ['claude'] }
      case 'agentSession.createSupport':
        return { ok: true, result: { supported: true } }
      case 'terminal.list':
        return { ok: true, result: { terminals: [] } }
      default:
        throw new Error(`Unexpected agent call: ${method}`)
    }
  }

  private async launch(params: z.infer<typeof launch>): Promise<PluginSessionCallResult> {
    this.launchRequests += 1
    await this.boundaries.cross('agent.launchReplay requested')
    const prior = this.launches.get(params.operationId)
    if (prior) {
      return prior.settled
        ? this.answer(prior.sessionId, params.target.worktree)
        : {
            ok: false,
            code: 'agent_session_operation_unknown',
            message: 'The launch is claimed but unsettled.'
          }
    }
    const sessionId = `${this.name}-session-${this.sessions.size + 1}`
    const row: LaunchRow = { settled: false, sessionId }
    this.launches.set(params.operationId, row)
    const workspaceId = params.target.worktree.replace(/^id:/, '')
    this.started.push({
      agent: params.agent,
      workspaceId,
      prompt: params.prompt?.text ?? null,
      surface: params.surface ?? null,
      permissionMode: params.sessionOptions?.permissionMode ?? null
    })
    this.sessions.set(sessionId, {
      sessionId,
      workspaceId,
      agent: params.agent,
      name: null,
      open: true,
      running: false,
      state: 'idle'
    })
    if (params.prompt) {
      this.launchPrompts.set(sessionId, params.prompt.text)
    }
    await this.boundaries.cross('agent.launchReplay performed')
    row.settled = true
    return this.answer(sessionId, params.target.worktree)
  }

  private answer(sessionId: string, worktree: string): PluginSessionCallResult {
    return { ok: true, result: launchResult(sessionId, worktree.replace(/^id:/, '')) }
  }

  launchOutcome = async (launchId: string): Promise<PluginLaunchOutcome> => {
    const row = this.launches.get(launchId)
    const workspaceId = row && this.sessions.get(row.sessionId)?.workspaceId
    return row?.settled && workspaceId
      ? { status: 'started', launch: launchResult(row.sessionId, workspaceId), recordedAt: 0 }
      : { status: 'unknown' }
  }

  private async send(
    params: z.infer<typeof send>,
    requestId: string
  ): Promise<PluginSessionCallResult> {
    this.sendRequests += 1
    await this.boundaries.cross('agent.send requested')
    const prior = this.sent.get(requestId)
    if (prior === 'pending') {
      return { ok: false, code: 'operation_unknown', message: 'The send may have landed.' }
    }
    if (!prior) {
      this.sent.set(requestId, 'pending')
      this.sends.push({ sessionId: params.id, text: params.text })
      await this.boundaries.cross('agent.send performed')
      this.sent.set(requestId, 'sent')
    }
    return {
      ok: true,
      result: {
        status: 'accepted',
        receipt: {
          v: 1,
          kind: 'chat',
          quirkySessionId: params.id,
          requestId,
          delivery: 'admitted_submitted',
          chat: {
            sessionId: params.id,
            epoch: 'epoch-1',
            operationId: requestId,
            fingerprint: requestId
          }
        }
      }
    }
  }

  chats = async (): Promise<PluginChatSession[]> => [...this.sessions.values()]
  unservedReason = async (): Promise<string | null> => null
  paneHandle = (): string | null => null
  isAsleep = (): boolean => false
  renameChat = async (sessionId: string, title: string): Promise<void> => {
    const session = this.sessions.get(sessionId)
    if (session) {
      session.name = title
    }
  }
  stopChat = async (sessionId: string): Promise<void> => {
    const session = this.sessions.get(sessionId)
    if (session) {
      session.open = false
    }
  }
}
