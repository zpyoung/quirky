import { useMemo, useState } from 'react'
import { View } from 'react-native'
import { AGENT_SESSION_TURN_UNDO_RUNTIME_CAPABILITY } from '../../src/shared/agent-session-runtime-capabilities'
import type { TurnUndoCaller } from '../../src/shared/turn-undo-caller'
import type { TurnUndoCardFile } from '../../src/shared/turn-undo-card'
import { TRACE_COST_METHOD } from '../../src/shared/trace-cost'
import { AGENT_SESSION_CHECKLIST_CAPABILITY } from '../../src/shared/verification-checklist'
import {
  STALE_PASS_CHECKLIST,
  STALE_PASS_CLAIM
} from '../../src/shared/verification-checklist.test-fixture'
import { HostStatusGatesContext } from '../src/components/host-protocol-gates-context'
import {
  MobileDecisionHostContext,
  type MobileDecisionHost
} from '../src/session/decisions/mobile-decision-host-context'
import type { MobileChatCostReport } from '../src/session/mobile-chat-cost-read'
import { MobileNativeChatCost } from '../src/session/MobileNativeChatCost'
import { MobileNativeChatTurnChangesCard } from '../src/session/MobileNativeChatTurnChangesCard'
import { MobileVerificationChecklistCard } from '../src/session/MobileVerificationChecklistCard'
import type { HostStatusGates } from '../src/transport/host-status-gates'
import { createRenderCheckRpcClient } from './render-check-rpc-client'

const NARROW = 320
const CREATED = 'scripts/check-queue.mjs'
const LEFT_ALONE = 'src/queue.ts'

const GATES: HostStatusGates = {
  hostCapabilities: [
    AGENT_SESSION_TURN_UNDO_RUNTIME_CAPABILITY,
    AGENT_SESSION_CHECKLIST_CAPABILITY
  ],
  floatingWorkspaceEnabled: false,
  desktopAppVersion: null,
  compatVerdict: { kind: 'ok' },
  hostProtocolWindow: { protocolVersion: undefined, minCompatibleMobileVersion: undefined },
  statusPending: false,
  statusReadable: true
}

const known = (tokens: number) => ({ tokens, unknownRequests: 0 })
const REPORT: MobileChatCostReport = {
  total: {
    requests: 3,
    tokens: { input: known(2_000), output: known(150), cacheRead: known(500) },
    cacheReadRatio: 0.25,
    prices: [
      {
        currency: 'USD',
        micros: 4_400,
        basis: { kind: 'estimate', table: { name: 'example-list', version: '1' } }
      }
    ],
    unpriced: { requests: 1, tokens: null }
  },
  recentLosses: [{ id: 'loss-1', turn: 2, cache: { lost: 900, explanation: 'system_time' } }],
  childrenNotReported: 0,
  turnsPartlyCollected: 1,
  coverage: { refused: 0, removed: 0, missing: 0 }
}

const COSTS = {
  client: createRenderCheckRpcClient((method) =>
    method === TRACE_COST_METHOD ? { status: 'report', report: REPORT } : undefined
  ),
  sessionId: 'render-check-chat'
}

/** Pi's edits on a host whose first undo is refused, and whose second leaves one file alone. */
function UndoOnHost() {
  const [edits, setEdits] = useState<TurnUndoCardFile[]>([
    { path: LEFT_ALONE, state: 'proven' },
    { path: CREATED, state: 'proven' }
  ])
  const host = useMemo<MobileDecisionHost>(() => {
    let presses = 0
    const turnUndo: TurnUndoCaller = {
      preview: async () => ({
        ok: true,
        previewId: 'preview',
        files: [
          { path: LEFT_ALONE, outcome: 'left-alone', reason: 'overlap' },
          { path: CREATED, outcome: 'undo', created: true }
        ],
        otherWriters: []
      }),
      undo: async () => {
        presses += 1
        if (presses === 1) {
          return { ok: false, reason: 'changed' }
        }
        setEdits([
          { path: LEFT_ALONE, state: 'left-alone', reason: 'overlap' },
          { path: CREATED, state: 'undone' }
        ])
        return {
          ok: true,
          files: [
            { path: LEFT_ALONE, state: 'left-alone', reason: 'overlap' },
            { path: CREATED, state: 'undone' }
          ]
        }
      },
      newOperationId: () => `press-${presses}`
    }
    return {
      hostKey: 'render-check-host',
      sessionId: 'render-check-chat',
      surface: { support: 'unsupported', answer: null, delivery: () => undefined },
      turnUndo,
      isWorking: false
    }
  }, [])
  return (
    <HostStatusGatesContext.Provider value={GATES}>
      <MobileDecisionHostContext.Provider value={host}>
        <MobileNativeChatTurnChangesCard
          disclosureKey="render-check-changes"
          changes={{
            turnId: 'turn-1',
            files: [
              { path: LEFT_ALONE, status: 'modified', added: 4, removed: 4 },
              { path: CREATED, status: 'added', added: 1, removed: 0 },
              { path: 'pnpm-lock.yaml', status: 'modified', added: 1, removed: 0 }
            ],
            review: { commandRan: true, otherWriters: [], reverted: [], undo: { files: edits } },
            endedAt: 1
          }}
        />
      </MobileDecisionHostContext.Provider>
    </HostStatusGatesContext.Provider>
  )
}

/** What a chat says once its turn is over: Pi's edits, its claims about checks, and its cost. */
export function FinishedTurnScene() {
  return (
    <View style={{ width: NARROW, maxWidth: '100%', padding: 12, gap: 24 }}>
      <UndoOnHost />
      <MobileVerificationChecklistCard
        checklist={{ ...STALE_PASS_CHECKLIST, claim: STALE_PASS_CLAIM }}
        fontScale={1}
      />
      <MobileNativeChatCost source={COSTS} />
    </View>
  )
}
