import { join } from 'node:path'
import { z } from 'zod'
import type { AgentLaunchResult } from '../../shared/agent-launch-intent'
import type { SessionReceiptResult } from '../../shared/plugins/session-operations'
import { operationFile, operationKey } from './plugin-operation-file'
import { launchedTerminal, readTerminals } from './plugin-session-inventory'
import type { FoundLaunch, LaunchRow, SessionAddress } from './plugin-session-launches'
import type { PluginLaunchOutcome, PluginSessionRuntime } from './plugin-session-runtime'
import type { PluginOperation, SessionReceipts } from './plugin-sessions'

type StartedReceipt = Extract<SessionReceiptResult, { state: 'started' }>

const stopRow = z.strictObject({
  pluginKey: z.string(),
  projectKey: z.string(),
  operationId: z.string()
}) satisfies z.ZodType<PluginOperation>

const keyOf = ({ pluginKey, projectKey, operationId }: PluginOperation) =>
  operationKey(pluginKey, projectKey, operationId)

function promptOf(launch: AgentLaunchResult | null): StartedReceipt['prompt'] {
  switch (launch?.prompt?.outcome) {
    case 'journaled':
    case 'handed-to-terminal':
      return 'sent'
    case 'not-delivered':
      return 'missed'
    default:
      return 'unconfirmed'
  }
}

/** Says what became of a plugin's launch, from what this host recorded. Never launches or resumes. */
export class PluginSessionReceipts implements SessionReceipts {
  private readonly stops: ReturnType<typeof operationFile<PluginOperation>>
  private readonly terminalIds: ReturnType<typeof operationFile<string>>
  private readonly inFlight = new Map<string, number>()

  constructor(
    profileDirectory: string,
    private readonly launches: { get(key: string): Promise<LaunchRow | undefined> },
    private readonly host: PluginSessionRuntime
  ) {
    this.stops = operationFile(join(profileDirectory, 'plugin-session-stops.json'), stopRow)
    this.terminalIds = operationFile(
      join(profileDirectory, 'plugin-session-terminal-ids.json'),
      z.string()
    )
  }

  /** Covers more than the launch: an agent whose plugin lost access is stopped after it. */
  async track<T>(operation: PluginOperation, work: () => Promise<T>): Promise<T> {
    const key = keyOf(operation)
    this.inFlight.set(key, (this.inFlight.get(key) ?? 0) + 1)
    try {
      return await work()
    } finally {
      const left = (this.inFlight.get(key) ?? 1) - 1
      if (left > 0) {
        this.inFlight.set(key, left)
      } else {
        this.inFlight.delete(key)
      }
    }
  }

  async recordStop({ pluginKey, projectKey, operationId }: PluginOperation): Promise<void> {
    const row = { pluginKey, projectKey, operationId }
    await this.stops.set(keyOf(row), row)
  }

  /** A new launch of the operation makes an earlier stop of it history. */
  async clearStop(key: string): Promise<void> {
    await this.stops.delete(key)
  }

  async read(operation: PluginOperation): Promise<SessionReceiptResult> {
    const key = keyOf(operation)
    if (this.inFlight.has(key)) {
      return { state: 'pending' }
    }
    const receipt = await this.settled(key)
    // A launch can begin while the files are read, and `missing` would then invite a second one.
    return this.inFlight.has(key) ? { state: 'pending' } : receipt
  }

  /** The launch behind a session, also one whose reply was lost, once the ledger says it started. */
  async find(
    rows: LaunchRow[],
    sessionId: string
  ): Promise<{ row: FoundLaunch; session: SessionAddress } | null> {
    const behind = (found: FoundLaunch[]) => {
      const row = found.find(({ session }) => session?.sessionId === sessionId)
      return row?.session ? { row, session: row.session } : null
    }
    return behind(rows) ?? behind(await this.found(rows.filter(({ session }) => !session)))
  }

  /** Looks up what became of lost launches. One without a session may still have an agent. */
  async found(rows: LaunchRow[]): Promise<FoundLaunch[]> {
    const looked = await Promise.all(rows.map((row) => (row.session ? row : this.recover(row))))
    return looked.filter((row) => row !== null)
  }

  /** Null for a launch that failed, so it left no agent. */
  private async recover(row: LaunchRow): Promise<FoundLaunch | null> {
    const outcome = await this.outcomeOf(row.launchId)
    if (outcome.status !== 'started') {
      return outcome.status === 'failed' ? null : row
    }
    const { outcome: placed } = outcome.launch
    return {
      ...row,
      session: {
        ...(await this.sessionOf(row, outcome.launch)),
        startedAt: new Date(outcome.recordedAt).toISOString(),
        handle: placed.handle,
        paneKey: placed.kind === 'terminal' ? (placed.paneKey ?? null) : null
      }
    }
  }

  private outcomeOf(launchId: string): Promise<PluginLaunchOutcome> {
    return this.host.launchOutcome(launchId).catch(() => ({ status: 'unknown' }))
  }

  private async settled(key: string): Promise<SessionReceiptResult> {
    if (await this.stops.get(key)) {
      return { state: 'stopped' }
    }
    const row = await this.launches.get(key)
    if (!row) {
      return { state: 'missing' }
    }
    const outcome = await this.outcomeOf(row.launchId)
    const launch = outcome.status === 'started' ? outcome.launch : null
    if (row.session) {
      const { sessionId, surface, agent, startedAt } = row.session
      const prompt = row.promptUndelivered ? 'missed' : promptOf(launch)
      return { state: 'started', sessionId, surface, agent, startedAt, prompt }
    }
    if (outcome.status === 'started') {
      return {
        state: 'started',
        ...(await this.sessionOf(row, outcome.launch)),
        startedAt: new Date(outcome.recordedAt).toISOString(),
        prompt: promptOf(launch)
      }
    }
    return { state: outcome.status === 'failed' ? 'missing' : 'unknown' }
  }

  /**
   * Fixed by the first answer. A terminal's own ID can show up later and goes when it closes, and a
   * plugin may have saved either.
   */
  terminalSessionId(launchId: string, sessionId: string): Promise<string> {
    return this.terminalIds.setOnce(launchId, sessionId)
  }

  /** The session as `sessions.launch` would have named it, for a launch whose reply was lost. */
  private async sessionOf(
    { launchId }: LaunchRow,
    { outcome }: AgentLaunchResult
  ): Promise<Pick<StartedReceipt, 'sessionId' | 'surface' | 'agent'>> {
    if (outcome.kind === 'structured') {
      const chats = await this.host.chats().catch(() => [])
      const agent = chats.find((chat) => chat.sessionId === outcome.sessionId)?.agent ?? null
      return { sessionId: outcome.sessionId, surface: 'chat', agent }
    }
    const terminals = await readTerminals(this.host).catch(() => [])
    const { handle, paneKey = null } = outcome
    const terminal = launchedTerminal(this.host, { sessionId: handle, handle, paneKey }, terminals)
    return {
      sessionId: await this.terminalSessionId(launchId, terminal?.quirkySessionId ?? handle),
      surface: 'terminal',
      agent: terminal?.agentIdentity ?? null
    }
  }
}
