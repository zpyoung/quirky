// The host's half of a module: typed handlers over its contract, checked at the edge so a handler
// only ever sees values its contract allows.

import type { z } from 'zod'
import type { CardMode } from '../../../shared/harness-bridge/card-mode'
import type {
  HarnessBridgeErrorCode,
  HarnessBridgeScope
} from '../../../shared/harness-bridge/harness-bridge-frames'
import type { CorrectionRun } from '../../native-chat/check-plan/check-corrections'
import type { ChatCheckPlan } from '../../native-chat/check-plan/host-check-plan'
import type { ChatKnowledge } from '../../native-chat/project-knowledge/host-project-knowledge'
import type {
  HarnessCommandContract,
  HarnessModuleContract,
  HarnessRequestContract
} from '../../../shared/harness-bridge/harness-module-contracts'
import type { ChatReports } from '../../native-chat/agent-session-wire/structured-agent-session-view-publishing'
import type { ChatCapabilities } from './chat-capabilities'

/** An answer the extension gets instead of a result. */
export class HarnessBridgeError extends Error {
  constructor(
    readonly code: HarnessBridgeErrorCode,
    message?: string
  ) {
    super(message ?? code)
    this.name = 'HarnessBridgeError'
  }
}

/** What the agent's own process says as a run is about to end. */
export type RunBoundary = Pick<
  CorrectionRun,
  'turnId' | 'stop' | 'messageWaiting' | 'messageTakenAt'
>

/** What a handler may use, all of it bound to one chat and one module. */
export type HostModuleCall = {
  turnId: string | null
  scope: HarnessBridgeScope
  /** Aborted when the extension cancels, runs out of time or disconnects. */
  signal: AbortSignal
  /** The turn of another agent run; undefined once the host no longer remembers it. */
  turnOf(run: number): Promise<string | null | undefined>
  /** What the chat's changes still need checked; null when this host can't tell. */
  checks: ChatCheckPlan | null
  /** Settles once the chat has every tool call the run made. Null while no agent runs. */
  runBoundary: (() => Promise<RunBoundary>) | null
  /** What the chat's project has learned; null while that module is off. */
  knowledge: ChatKnowledge | null
  /** What the chat's own workspace is granted, asked again each time; null where nothing can be. */
  capabilities: ChatCapabilities | null
  /** Null where the chat has no host that can show one. */
  views: ChatReports | null
  /** When the agent may show a card, as the person has it now. */
  cards: CardMode
  /** Settles once the chat has the row of this tool call, or after a moment without it. */
  toolStarted(toolCallId: string): Promise<void>
  /** The payloads this module reported under `name`, oldest first. */
  reported<T>(name: string, schema: z.ZodType<T>): T[]
  /** Keeps something of the host's own under `name`, once per `id` and only the latest few. The
   *  extension can't write it: no event of the module has that name. `reported` reads it back. */
  remember(name: string, id: string, value: unknown): void
  /** Stores a command, then sends it. An answer that never comes stays visible in the chat. */
  command<P, R>(name: string, contract: HarnessCommandContract<P, R>, params: P): void
  /** One row in the chat that says what the module did last. Every client shows it, phones too;
   *  null adds none, and corrects one that is there. `correct` never adds one. */
  note(text: string | null, how?: 'correct'): void
}

type HostRequest = (params: unknown, call: HostModuleCall) => Promise<unknown>
type HostEvent = {
  parse(payload: unknown): unknown
  /** Runs once an event is stored, and never for a duplicate. */
  stored(payload: unknown, call: HostModuleCall): void
  /** What the chat keeps of an event and the one before it; without this, the event as it came. */
  join?(earlier: unknown, latest: unknown): unknown
}

/** A tool call as Pi's own output tells of it, whatever the extension says. */
export type PiToolReport = {
  phase: 'start' | 'end'
  toolCallId: string
  toolName: string
  /** With `start`: what the model asked for. */
  args?: unknown
  /** With `end`: it failed, or it never ran. */
  isError?: boolean
}

export type HostHarnessModule = {
  contract: HarnessModuleContract
  requests: Readonly<Record<string, HostRequest>>
  events: Readonly<Record<string, HostEvent>>
  /** Told only while the module is on. */
  toolReported?(report: PiToolReport, call: Pick<HostModuleCall, 'turnId' | 'note'>): void
  /** A person decided about the project's knowledge, in this chat or another. */
  knowledgeDecided?(waiting: number, call: HostModuleCall): void
  /** Lets go of what the module holds: a person turned it off, or its process is over. */
  stopped?(): void
}

function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new HarnessBridgeError('invalid', 'the message does not match its contract')
  }
  return result.data
}

export function hostRequest<P, R>(
  contract: HarnessRequestContract<P, R>,
  answer: (params: P, call: HostModuleCall) => R | Promise<R>
): HostRequest {
  return async (params, call) =>
    contract.result.parse(await answer(parsed(contract.params, params), call))
}

export function hostEvent<P>(
  schema: z.ZodType<P>,
  stored: (payload: P, call: HostModuleCall) => void,
  join?: (earlier: P, latest: P) => P
): HostEvent {
  return {
    parse: (payload) => parsed(schema, payload),
    stored: (payload, call) => stored(parsed(schema, payload), call),
    ...(join
      ? {
          join: (earlier, latest) => {
            // Another version may have stored it; that must not refuse every later event.
            const known = schema.safeParse(earlier)
            return known.success ? join(known.data, parsed(schema, latest)) : latest
          }
        }
      : {})
  }
}

/** A module's handlers, one for each request and event its contract names. */
export function defineHostModule<Contract extends HarnessModuleContract>(
  contract: Contract,
  handlers: {
    requests: Record<keyof Contract['requests'] & string, HostRequest>
    events: Record<keyof Contract['events'] & string, HostEvent>
  } & Pick<HostHarnessModule, 'knowledgeDecided'>
): HostHarnessModule {
  return { contract, ...handlers }
}
