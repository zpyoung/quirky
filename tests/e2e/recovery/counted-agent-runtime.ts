import { z } from 'zod'
import type {
  PluginChatSession,
  PluginSessionCallResult,
  PluginSessionRuntime
} from '../../../src/main/plugins/plugin-session-runtime'
import type { ExitBoundaries } from './exit-boundaries'

const launch = z.object({
  operationId: z.string(),
  agent: z.string(),
  target: z.object({ worktree: z.string() }),
  prompt: z.object({ text: z.string() }).optional()
})
const send = z.object({ id: z.string(), text: z.string() })

type LaunchRow = { settled: boolean; sessionId: string }

/**
 * The one external boundary the fixtures replace. It starts no agent: it counts what a provider
 * would have been asked to do, and keeps the launch ledger's rule from `agent-launch-replay.ts`:
 * an id is claimed before the effect, and a claimed id with no recorded outcome answers unknown.
 * Sends follow `agent-send.ts` the same way.
 * It outlives every simulated restart, as agents and the ledger on disk do.
 */
export class CountedAgentRuntime implements PluginSessionRuntime {
  readonly sessions = new Map<string, PluginChatSession>()
  /** What each started session was told, in order. */
  readonly prompts: string[] = []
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
        ? this.started(prior.sessionId, params.target.worktree)
        : {
            ok: false,
            code: 'agent_session_operation_unknown',
            message: 'The launch is claimed but unsettled.'
          }
    }
    const sessionId = `${this.name}-session-${this.sessions.size + 1}`
    const row: LaunchRow = { settled: false, sessionId }
    this.launches.set(params.operationId, row)
    this.prompts.push(params.prompt?.text ?? '')
    this.sessions.set(sessionId, {
      sessionId,
      workspaceId: params.target.worktree.replace(/^id:/, ''),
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
    return this.started(sessionId, params.target.worktree)
  }

  private started(sessionId: string, worktree: string): PluginSessionCallResult {
    return {
      ok: true,
      result: {
        outcome: { kind: 'structured', sessionId, handle: sessionId },
        worktreeId: worktree.replace(/^id:/, ''),
        receipt: {
          mode: 'structured',
          preferred: 'structured',
          reason: 'requested',
          detail: '.'
        }
      }
    }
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
