// The host's half of the trajectory module, for one chat. Nothing it is told is stored here: it
// hands every batch to the recorder, which drops it unless collection is allowed.

import { TRAJECTORY_CONTEXT_VERSION } from '../../../packages/plugin-sdk/trajectory'
import type { AgentJournalItemBody } from '../../../shared/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'
import { TRAJECTORY_CONTRACT } from '../../../shared/harness-bridge/trajectory-module-contract'
import { sessionIdFromFileName } from '../../ai-vault/session-scanner-accumulator'
import type { JournaledToolCall } from '../../trajectory-capture/trace-open-calls'
import type { JournaledTurn } from '../../trajectory-capture/trace-open-turns'
import {
  TraceRecorderBusyError,
  type TraceOrigin,
  type TraceRecorder
} from '../../trajectory-capture/trace-recorder'
import type { PiRpcResolvedLaunch } from '../rpc-launch-resolution'
import {
  defineHostModule,
  HarnessBridgeError,
  hostRequest,
  type HostHarnessModule
} from './host-module'

const { requests } = TRAJECTORY_CONTRACT

export type PiSessionLineage = Pick<
  PiRpcResolvedLaunch,
  'previous' | 'sessionFile' | 'forkFile' | 'replacement'
>

/** Which earlier Pi session of the chat, if any, this start goes on from. */
export function piTraceOrigin(lineage: PiSessionLineage): TraceOrigin {
  const { previous, sessionFile, forkFile, replacement } = lineage
  if (forkFile) {
    return { kind: 'fork', parentAttempt: sessionIdFromFileName(forkFile) }
  }
  if (replacement && previous) {
    return { kind: 'reset', parentAttempt: sessionIdFromFileName(previous.handle.nativeId) }
  }
  return { kind: sessionFile ? 'resume' : 'new' }
}

type VisitItems = (
  visit: (itemId: string, sequence: number, body: AgentJournalItemBody) => void
) => void

export function journaledToolCalls(visitItems: VisitItems): JournaledToolCall[] {
  const calls: JournaledToolCall[] = []
  visitItems((_itemId, _sequence, body) => {
    if (body.kind === 'tool-call') {
      calls.push(body)
    }
  })
  return calls
}

export function journaledTurns(visitItems: VisitItems): JournaledTurn[] {
  const turns: JournaledTurn[] = []
  visitItems((_itemId, _sequence, body) => {
    const turn = readAgentJournalTurn(body)
    if (turn) {
      turns.push(turn)
    }
  })
  return turns
}

export function trajectoryModule(recorder: TraceRecorder): HostHarnessModule {
  return defineHostModule(TRAJECTORY_CONTRACT, {
    requests: {
      collection: hostRequest(requests.collection, async () => {
        const collection = await recorder.collection()
        return collection
          ? { open: true as const, ...collection, contextVersion: TRAJECTORY_CONTEXT_VERSION }
          : { open: false as const }
      }),
      capture: hostRequest(requests.capture, async (batch, call) => {
        try {
          const kept = await recorder.capture(batch, call.turnOf)
          return kept ? { open: true as const, ...kept } : { open: false as const }
        } catch (error) {
          throw error instanceof TraceRecorderBusyError ? new HarnessBridgeError('busy') : error
        }
      })
    },
    events: {}
  })
}
