import { randomUUID } from 'node:crypto'
import type { StructuredAgentSessionAdapter } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { ProviderAcquisitionStarts } from '../provider-process/provider-acquisition-starts'
import { copyAcpConversation, deleteAcpConversationCopy } from './acp-conversation-copy'
import type { AcpStructuredConnection } from './acp-structured-connection'
import type { AcpStructuredSessionAdapterDeps } from './acp-structured-session-adapter-deps'

/** Copy children have their own cleanup lifecycle; they never gate the original chat's start. */
export class AcpConversationCopies {
  private readonly children = new ProviderAcquisitionStarts<AcpStructuredConnection>()
  private readonly shutdown = new AbortController()
  private readonly pending = new Set<Promise<unknown>>()

  constructor(private readonly deps: AcpStructuredSessionAdapterDeps) {}

  copy: NonNullable<StructuredAgentSessionAdapter['copyConversation']> = (input) =>
    this.run((options) => copyAcpConversation(this.deps, input, options))

  deleteCopy: NonNullable<StructuredAgentSessionAdapter['deleteConversationCopy']> = (input) =>
    this.run((options) => deleteAcpConversationCopy(this.deps, input, options))

  private async run<T>(
    work: (options: {
      signal: AbortSignal
      track: (connection: AcpStructuredConnection) => void
    }) => Promise<T>
  ): Promise<T> {
    // A copy runs the agent too, so it is fenced like a chat start.
    const gate = this.deps.spec.launchGate?.enter(this.shutdown.signal)
    const running = work({
      signal: gate?.signal ?? this.shutdown.signal,
      track: (connection) => {
        this.children.retainFailed(randomUUID(), connection)
        this.deps.spec.launchGate?.retain(connection)
      }
    })
    this.pending.add(running)
    try {
      return await running
    } finally {
      this.pending.delete(running)
      gate?.leave()
    }
  }

  async closeAll(): Promise<boolean> {
    this.shutdown.abort()
    await Promise.allSettled(this.pending)
    const closed = await Promise.all(
      this.children.failedSessionIds().map((id) => this.children.stopFailed(id))
    )
    return closed.every(Boolean)
  }
}
