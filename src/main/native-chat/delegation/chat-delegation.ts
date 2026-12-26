// What a lead's chat may ask of the host that runs its specialists.

import type {
  DelegatedProposal,
  DelegatedTaskRequest
} from '../../../shared/delegation/delegated-task'

export type DelegationStart = {
  /** Names the request, so a repeated one starts nothing. */
  callId: string
  background: boolean
  tasks: readonly DelegatedTaskRequest[]
  /** What the lead may do now. */
  leadTools: readonly string[]
}

export type DelegationAnswer =
  | { status: 'running' | 'settled'; id: string; text: string }
  | { status: 'refused'; text: string }

/** One lead's delegations. */
export type ChatDelegation = {
  /** An aborted `signal` says that nobody reads the answer any more. */
  start(request: DelegationStart, signal: AbortSignal): Promise<DelegationAnswer>
  /** Waits up to `waitMs` for the results. Handed to a tool call, they count as delivered once Pi
   *  says that call ended well. */
  results(
    request: { callId: string; id: string | null; waitMs: number },
    signal: AbortSignal
  ): Promise<DelegationAnswer>
  /** Without an `id`: what the tool call `callId` started and waited for. */
  stop(target: {
    id: string | null
    taskId: string | null
    callId: string
  }): Promise<DelegationAnswer>
  /** The workspace now, for files that only edit tasks may change from here on, or why this chat
   *  can't have any. */
  isolated(): Promise<{ tree: string } | { refusal: string }>
  /** What the chat's finished edit tasks left. */
  proposals(): DelegatedProposal[]
  toolEnded(callId: string, isError: boolean): void
  /** The lead's program is gone, with every call it had open. */
  leadStopped(): void
}
