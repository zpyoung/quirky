// What the structured `agentSession.*` surface IS, and how to call each method.
//
// Split from the skew scenarios so the manifest stays readable as it grows: this file answers
// "which methods exist, what each must reach and return, and what params it takes"; the suite
// next to it answers "what happens when the two builds disagree".
//
// Adding a method here is the deliberate act the cross-version gate exists to force. A new entry
// makes the suite call it in both skew directions, so an addition cannot land without someone
// stating what an older peer does with it.

import { attachFingerprintFields } from '../../../src/main/native-chat/agent-session-wire/structured-agent-session-attach'
import type { AgentSessionAttachParams } from '../../../src/main/native-chat/agent-session-wire/structured-agent-session-attach'
import { computeAgentSessionPayloadFingerprint } from '../../../src/shared/agent-session-mutation-envelope'
import type { AgentSessionCompletedFork } from '../../../src/shared/rpc-contract/structured-agent-session-params'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../../src/shared/structured-agent-session-send-mutation'

import {
  SESSION,
  WORKSPACE,
  THREAD,
  NOW,
  ATTENTION_READ,
  FORK_METHOD,
  REWIND_METHOD,
  ITEM_DETAIL_METHOD
} from './structured-agent-session-surface-calls'

export {
  SESSION,
  WORKSPACE,
  THREAD,
  NOW,
  ATTENTION_READ,
  FORK_METHOD,
  REWIND_METHOD,
  CONVERSATION_OUTLINE_METHOD,
  ITEM_DETAIL_METHOD,
  STATUS_FEED_METHOD,
  TURN_COMPLETION_FEED_METHOD,
  STRUCTURED_CALLS
} from './structured-agent-session-surface-calls'

let operations = 0

/** Each test starts the ledger's operation ids from zero, so one test's envelopes cannot be
 *  mistaken for a replay of another's. */
export function resetOperationIds(): void {
  operations = 0
}

/** `<13-digit ms>-<32 hex>`, the only shape the durable ledger accepts. */
function operationId(): string {
  operations += 1
  return `${NOW}-${operations.toString(16).padStart(32, '0')}`
}

export function envelope(args: {
  method: string
  fields: Record<string, unknown>
  fence: number | null
}): Record<string, unknown> {
  return {
    sessionId: SESSION,
    clientOperationId: operationId(),
    expectedRuntimeFence: args.fence,
    payloadFingerprint: computeAgentSessionPayloadFingerprint({
      method: args.method,
      sessionId: SESSION,
      fields: args.fields
    })
  }
}

export function completedForkParams(completed: AgentSessionCompletedFork): Record<string, unknown> {
  const fields = {
    completed,
    ...(completed.sideQuestion === undefined ? {} : { title: 'Side chat' })
  }
  return { envelope: envelope({ method: FORK_METHOD, fields, fence: 1 }), ...fields }
}

export function attachParams(fence: number | null): Record<string, unknown> {
  const params = {
    envelope: { sessionId: SESSION, clientOperationId: operationId(), expectedRuntimeFence: fence },
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: WORKSPACE,
      workspaceKind: 'git-worktree'
    },
    provider: 'codex',
    agent: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: '/home/dev/.codex' },
    runtimeKind: 'native',
    providerHandle: { kind: 'codex', threadId: THREAD }
  }
  return {
    ...params,
    envelope: {
      ...params.envelope,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.attach',
        sessionId: SESSION,
        fields: attachFingerprintFields(params as unknown as AgentSessionAttachParams)
      })
    }
  }
}

export function createIntentParams(): Record<string, unknown> {
  const worktree = `id:${WORKSPACE}`
  const fields = { worktree, agent: 'codex' }
  return { envelope: envelope({ method: 'agentSession.create', fields, fence: null }), ...fields }
}

/** Built by the sender clients use, so an older host is handed exactly what a current client puts
 *  on the wire, fingerprint included. */
export function sendParams(
  text: string,
  fence: number,
  sentDelivery?: 'queue-if-active',
  options?: Readonly<Record<string, string>>
): Record<string, unknown> {
  return structuredAgentSessionMessageSendMutation({
    sessionId: SESSION,
    clientOperationId: operationId(),
    expectedRuntimeFence: fence,
    body: structuredAgentSessionSendBody(text, []),
    ...(sentDelivery ? { delivery: sentDelivery } : {}),
    ...(options ? { options } : {})
  })
}

const VIEW_SPEC = { title: 't', root: { type: 'markdown', props: { text: 'x' } } }

/** Fields of each mutation added after the gate was last extended; the envelope fingerprints them. */
const ADDED_MUTATION_FIELDS: Record<string, Record<string, unknown>> = {
  [FORK_METHOD]: {},
  'agentSession.queuedMessageMove': { messageId: 'queued-1', toIndex: 0 },
  'agentSession.switchHarness': { agent: 'claude', interrupt: 'none', carryPrompts: true },
  'agentSession.turnRevert': {
    turnId: 'turn-1',
    targets: [{ kind: 'delete-created', path: 'src/a.ts' }]
  },
  'agentSession.freshStart': { previewId: 'preview-1' },
  'agentSession.turnUndo': { turnId: 'turn-1', previewId: 'preview-1' },
  'agentSession.candidateCheckpointRestore': {
    objectiveRevision: 'rev-1',
    candidate: 1,
    previewId: 'preview-1'
  },
  'agentSession.view.open': { spec: VIEW_SPEC },
  'agentSession.view.update': { viewId: 'view-1', spec: VIEW_SPEC },
  'agentSession.view.patch': { viewId: 'view-1', patch: { ops: [] } },
  'agentSession.view.close': { viewId: 'view-1' },
  'agentSession.view.reply': {
    viewId: 'view-1',
    expectedVersion: 1,
    actionId: 'keep',
    values: {}
  },
  'agentSession.workflow.act': {
    pluginKey: 'lab.check-in',
    workflowId: 'pulse',
    generation: 'one',
    expectedRevision: 0,
    stepId: null,
    event: { kind: 'start', text: 'Hello' }
  },
  'agentSession.workflow.exit': {
    instanceId: '11111111-1111-4111-8111-111111111111',
    expectedRevision: 1
  },
  'agentSession.workflow.tool': { tool: 'list' },
  'agentSession.consult.start': {
    leadSessionId: SESSION,
    peers: [{ kind: 'name', name: 'neon' }],
    brief: 'Is this safe?'
  },
  'agentSession.consult.openPoint': { leadSessionId: SESSION, peer: 'neon', text: 'disputed' },
  'agentSession.consult.stopPeer': {
    leadSessionId: SESSION,
    consultId: 'consult-1',
    peerKey: 'saved:peer-1'
  },
  'agentSession.consult.ownerSend': { leadSessionId: SESSION, text: '@@neon is this safe?' },
  'agentSession.consult.retry': {
    leadSessionId: SESSION,
    consultId: 'consult-1',
    peerKey: 'saved:peer-1'
  },
  'agentSession.consult.startFresh': { leadSessionId: SESSION, peerKey: 'saved:peer-1' },
  'agentSession.consult.markOpen': { leadSessionId: SESSION, peerCardItemId: 'item-1' },
  'agentSession.consult.resolve': {
    leadSessionId: SESSION,
    openPointId: 'point-1',
    resolution: 'dismissed'
  },
  'agentSession.consult.continueToLead': { leadSessionId: SESSION, consultId: 'consult-1' },
  'agentSession.consult.debate.start': {
    leadSessionId: SESSION,
    peer: { kind: 'name', name: 'neon' },
    topic: 'Locks'
  },
  'agentSession.consult.debate.control': {
    leadSessionId: SESSION,
    debateId: 'debate-1',
    action: 'wrap-up'
  },
  'agentSession.consult.debate.destinations': { leadSessionId: SESSION },
  'agentSession.consult.debate.export': {
    leadSessionId: SESSION,
    debateId: 'debate-1',
    destination: { pluginKey: 'lab.notebook', projectKey: 'project:a', generation: 'v1' },
    title: 'Keep the lock',
    context: 'c',
    summary: 'd',
    openPoints: 'q'
  }
}

const ADDED_READ_PARAMS: Record<string, Record<string, unknown>> = {
  'agentSession.contextChange': {
    sessionId: SESSION,
    change: { kind: 'unpin', id: 'pin-1', revision: '1' }
  },
  'agentSession.knowledgeChange': {
    sessionId: SESSION,
    change: { kind: 'delete', id: 'kn_entry-01' }
  },
  'agentSession.readSkillFile': { sessionId: SESSION, path: 'skills/demo/SKILL.md' },
  'agentSession.subscribeSubagentTranscript': { sessionId: SESSION, runId: 'run-1' },
  'agentSession.turnBehavior': { sessionId: SESSION, turnId: 'turn-1', pair: null },
  'agentSession.turnSource': {
    sessionId: SESSION,
    turnId: 'turn-1',
    pair: { fromTree: 'a'.repeat(40), toTree: 'b'.repeat(40) },
    side: 'after',
    path: 'src/a.ts',
    line: 1,
    endLine: 2
  },
  'agentSession.turnDiff': { sessionId: SESSION, turnId: 'turn-1', path: 'src/a.ts' },
  'agentSession.freshStartPreview': { sessionId: SESSION },
  'agentSession.turnUndoPreview': { sessionId: SESSION, turnId: 'turn-1' },
  'agentSession.candidateCheckpoints': { sessionId: SESSION, objectiveRevision: 'rev-1' },
  'agentSession.candidateCheckpointRecord': { sessionId: SESSION, objectiveRevision: 'rev-1' },
  'agentSession.candidateCheckpointPromote': {
    sessionId: SESSION,
    objectiveRevision: 'rev-1',
    candidate: 1
  },
  'agentSession.candidateCheckpointPreview': {
    sessionId: SESSION,
    objectiveRevision: 'rev-1',
    candidate: 1
  },
  'agentSession.candidateCheckpointExport': {
    sessionId: SESSION,
    objectiveRevision: 'rev-1',
    candidate: 1
  },
  'agentSession.candidateCheckpointExports': { sessionId: SESSION, objectiveRevision: 'rev-1' },
  'agentSession.candidateCheckpointExportCleanup': { sessionId: SESSION, exportId: 'export-1' },
  'agentSession.candidateCheckpointObjective': { sessionId: SESSION },
  'agentSession.candidateCheckpointObjectiveSet': {
    sessionId: SESSION,
    expectedCurrent: 'rev-1'
  },
  'agentSession.view.get': { sessionId: SESSION, viewId: 'view-1' },
  'agentSession.workflow.artifact': {
    sessionId: SESSION,
    instanceId: '11111111-1111-4111-8111-111111111111',
    revision: 1,
    id: 'report'
  },
  'agentSession.workflow.read': { sessionId: SESSION },
  'agentSession.consult.wait': { consultId: 'consult-1' },
  'agentSession.consult.roster': { leadSessionId: SESSION }
}

/** Schema-valid params per method; values only need to survive validation. */
export function paramsFor(method: string): unknown {
  const fence = 1
  switch (method) {
    case 'agentSession.createSupport':
      return { worktree: `id:${WORKSPACE}`, agent: 'codex' }
    case 'agentSession.create':
      return createIntentParams()
    case 'agentSession.ensure':
      return attachParams(fence)
    case 'agentSession.conversationCommand': {
      const fields = { command: 'compact' }
      return { envelope: envelope({ method, fields, fence }), ...fields }
    }
    case 'agentSession.send':
      return sendParams('hi', fence)
    case REWIND_METHOD: {
      const fields = { itemId: 'item-1', expectedEpoch: 'current-epoch' }
      return { envelope: envelope({ method, fields, fence }), ...fields }
    }
    case 'agentSession.undoRewind':
      return { sessionId: SESSION, action: 'status' }
    case 'agentSession.rewindCheckpoint':
      return { sessionId: SESSION, itemId: 'item-1' }
    case 'agentSession.undoRewindFiles':
      return { sessionId: SESSION }
    case 'agentSession.cancel':
      return {
        envelope: envelope({ method: 'agentSession.cancel', fields: { turnId: 'turn-1' }, fence }),
        turnId: 'turn-1'
      }
    case 'agentSession.queuedMessageSend':
    case 'agentSession.queuedMessageDelete': {
      const fields = { messageId: 'queued-1' }
      return { envelope: envelope({ method, fields, fence }), ...fields }
    }
    case 'agentSession.queuedMessagesResume':
      return { envelope: envelope({ method, fields: {}, fence }) }
    case 'agentSession.queuedMessagesSendAll': {
      const fields = {
        entries: [
          { messageId: 'queued-1', fingerprint: 'a'.repeat(64) },
          { messageId: 'queued-2', fingerprint: 'b'.repeat(64) }
        ]
      }
      return { envelope: envelope({ method, fields, fence }), ...fields }
    }
    case 'agentSession.queuedMessageUpdate': {
      const fields = { messageId: 'queued-1', expectedBodyFingerprint: 'a'.repeat(64), text: 'hi' }
      return { envelope: envelope({ method, fields, fence }), ...fields }
    }
    case 'agentSession.queuedMessageEditHold':
      return {
        sessionId: SESSION,
        messageId: 'queued-1',
        editId: 'edit-1',
        action: 'acquire',
        expectedBodyFingerprint: 'a'.repeat(64)
      }
    case 'agentSession.respondToApproval':
    case 'agentSession.respondToQuestion': {
      const fields = { itemId: 'item-1', expectedRevision: 1, optionId: 'allow' }
      return { envelope: envelope({ method, fields, fence }), ...fields }
    }
    case 'agentSession.setOption': {
      const fields = { key: 'model', value: 'gpt-5' }
      return { envelope: envelope({ method, fields, fence }), ...fields }
    }
    case 'agentSession.history':
      return { sessionId: SESSION, direction: 'tail' }
    case ITEM_DETAIL_METHOD:
      return { sessionId: SESSION, itemId: 'item-1' }
    case 'agentSession.sleepWorkspace':
      return { workspaceId: WORKSPACE }
    case 'agentSession.currentRequests':
      return { sessionId: SESSION, version: '00000000-0000-4000-8000-000000000001' }
    case 'agentSession.acknowledgeAttention':
      return { ...ATTENTION_READ, observedCursor: { ...ATTENTION_READ.observedCursor } }
    case 'agentSession.modelCatalog':
      return { agent: 'codex', sessionId: SESSION }
    case 'agentSession.readVisual':
      return { sessionId: SESSION, file: 'usage-chart.html' }
    case 'agentSession.hold':
    case 'agentSession.release':
      return { sessionId: SESSION, holderId: 'surface-1' }
    case 'agentSession.agents':
    case 'agentSession.subscribeAvailability':
    case 'agentSession.restartResumable':
    case 'agentSession.restartResumableDismiss':
    case 'agentSession.restartResume':
    case 'agentSession.restartContinue':
      // Whole-surface calls: they name no session, and resume/continue narrow by an optional list.
      return {}
    case 'agentSession.continueInterrupted':
      return { sessionId: SESSION, turnItemId: 'legacy:codex:s:turn-1' }
    default: {
      const fields = ADDED_MUTATION_FIELDS[method]
      if (fields) {
        return { envelope: envelope({ method, fields, fence }), ...fields }
      }
      return ADDED_READ_PARAMS[method] ?? { sessionId: SESSION }
    }
  }
}
