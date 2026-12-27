// Every `agentSession.*` method with valid params, as tables the suites iterate. Adding a method
// means adding it to exactly one of these.

import {
  attachParams,
  envelope,
  sendParams,
  SESSION
} from './structured-agent-session-rpc.test-fixture'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session-mutation-envelope'

const lead = { envelope: envelope(), leadSessionId: SESSION }

/** Every `agentSession.consult.*` method; each is also a work method below. */
export const CONSULT_METHODS = [
  {
    method: 'agentSession.consult.start',
    params: { ...lead, peers: [{ kind: 'name', name: 'neon' }], brief: 'Is this safe?' }
  },
  { method: 'agentSession.consult.wait', params: { consultId: 'consult-1' } },
  { method: 'agentSession.consult.openPoint', params: { ...lead, peer: 'neon', text: 'disputed' } },
  { method: 'agentSession.consult.ownerSend', params: { ...lead, text: '@@neon is this safe?' } },
  {
    method: 'agentSession.consult.retry',
    params: { ...lead, consultId: 'consult-1', peerKey: 'saved:peer-1' }
  },
  {
    method: 'agentSession.consult.stopPeer',
    params: { ...lead, consultId: 'consult-1', peerKey: 'saved:peer-1' }
  },
  { method: 'agentSession.consult.startFresh', params: { ...lead, peerKey: 'saved:peer-1' } },
  { method: 'agentSession.consult.markOpen', params: { ...lead, peerCardItemId: 'item-1' } },
  {
    method: 'agentSession.consult.resolve',
    params: { ...lead, openPointId: 'point-1', resolution: 'dismissed' }
  },
  { method: 'agentSession.consult.continueToLead', params: { ...lead, consultId: 'consult-1' } },
  {
    method: 'agentSession.consult.debate.start',
    params: { ...lead, peer: { kind: 'name', name: 'neon' }, topic: 'Locks' }
  },
  {
    method: 'agentSession.consult.debate.control',
    params: { ...lead, debateId: 'debate-1', action: 'wrap-up' }
  },
  { method: 'agentSession.consult.debate.destinations', params: lead },
  {
    method: 'agentSession.consult.debate.export',
    params: {
      ...lead,
      debateId: 'debate-1',
      destination: { pluginKey: 'lab.notebook', projectKey: 'project:a', generation: 'v1' },
      title: 'Keep the lock',
      context: 'c',
      summary: 'd',
      openPoints: 'q'
    }
  },
  { method: 'agentSession.consult.roster', params: { leadSessionId: SESSION } }
] as const

/** Stops or retires work the caller already owns; none of these builds a host. */
export const CLEANUP_METHODS = [
  {
    method: 'agentSession.close',
    params: { sessionId: SESSION },
    hostCall: 'close'
  },
  {
    method: 'agentSession.sleepWorkspace',
    params: { workspaceId: 'workspace-1' },
    hostCall: 'sleepWorkspace'
  },
  {
    method: 'agentSession.cancel',
    params: { envelope: envelope(), turnId: 'turn-1' },
    hostCall: 'cancel'
  },
  // A no-op kept for older clients: it answers without reaching the host.
  {
    method: 'agentSession.release',
    params: { sessionId: SESSION, holderId: 'surface-1' },
    hostCall: null,
    result: { released: true }
  },
  {
    method: 'agentSession.unsubscribe',
    params: { sessionId: SESSION },
    hostCall: null,
    result: { unsubscribed: true }
  }
] as const

/** Starts, extends, retains or reads work. */
export const WORK_METHODS = [
  { method: 'agentSession.createSupport', params: { worktree: 'id:workspace-1', agent: 'codex' } },
  {
    method: 'agentSession.create',
    params: {
      envelope: envelope({
        expectedRuntimeFence: null,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.create',
          sessionId: SESSION,
          fields: { worktree: 'id:workspace-1', agent: 'codex' }
        })
      }),
      worktree: 'id:workspace-1',
      agent: 'codex'
    }
  },
  { method: 'agentSession.ensure', params: attachParams() },
  { method: 'agentSession.send', params: sendParams() },
  {
    method: 'agentSession.queuedMessageSend',
    params: { envelope: envelope(), messageId: 'queued-1' }
  },
  {
    method: 'agentSession.queuedMessageDelete',
    params: { envelope: envelope(), messageId: 'queued-1' }
  },
  {
    method: 'agentSession.queuedMessageMove',
    params: { envelope: envelope(), messageId: 'queued-1', toIndex: 0 }
  },
  { method: 'agentSession.queuedMessagesResume', params: { envelope: envelope() } },
  { method: 'agentSession.fork', params: { envelope: envelope() } },
  {
    method: 'agentSession.switchHarness',
    params: { envelope: envelope(), agent: 'claude', interrupt: 'none', carryPrompts: true }
  },
  {
    method: 'agentSession.view.open',
    params: {
      envelope: envelope(),
      spec: { title: 't', root: { type: 'markdown', props: { text: 'x' } } }
    }
  },
  {
    method: 'agentSession.view.update',
    params: {
      envelope: envelope(),
      viewId: 'view-1',
      spec: { title: 't', root: { type: 'markdown', props: { text: 'x' } } }
    }
  },
  {
    method: 'agentSession.view.patch',
    params: { envelope: envelope(), viewId: 'view-1', patch: { ops: [] } }
  },
  { method: 'agentSession.view.close', params: { envelope: envelope(), viewId: 'view-1' } },
  {
    method: 'agentSession.view.reply',
    params: {
      envelope: envelope(),
      viewId: 'view-1',
      expectedVersion: 1,
      actionId: 'keep',
      values: {}
    }
  },
  {
    method: 'agentSession.workflow.act',
    params: {
      envelope: envelope(),
      pluginKey: 'lab.check-in',
      workflowId: 'pulse',
      generation: 'one',
      expectedRevision: 0,
      stepId: null,
      event: { kind: 'start', text: 'Hello' }
    }
  },
  {
    method: 'agentSession.workflow.artifact',
    params: {
      sessionId: SESSION,
      instanceId: '11111111-1111-4111-8111-111111111111',
      revision: 1,
      id: 'report'
    }
  },
  {
    method: 'agentSession.workflow.exit',
    params: {
      envelope: envelope(),
      instanceId: '11111111-1111-4111-8111-111111111111',
      expectedRevision: 1
    }
  },
  { method: 'agentSession.workflow.read', params: { sessionId: SESSION } },
  { method: 'agentSession.workflow.tool', params: { envelope: envelope(), tool: 'list' } },
  ...CONSULT_METHODS,
  {
    method: 'agentSession.rewind',
    params: { envelope: envelope(), itemId: 'chosen', expectedEpoch: 'epoch' }
  },
  {
    method: 'agentSession.respondToApproval',
    params: { envelope: envelope(), itemId: 'item-1', expectedRevision: 1, optionId: 'allow' }
  },
  {
    method: 'agentSession.respondToQuestion',
    params: { envelope: envelope(), itemId: 'item-1', expectedRevision: 1, optionId: 'yes' }
  },
  {
    method: 'agentSession.setOption',
    params: { envelope: envelope(), key: 'model', value: 'gpt-live' }
  },
  { method: 'agentSession.handoffStatus', params: { sessionId: SESSION } },
  { method: 'agentSession.options', params: { sessionId: SESSION } },
  { method: 'agentSession.modelCatalog', params: { agent: 'codex', sessionId: SESSION } },
  { method: 'agentSession.history', params: { sessionId: SESSION, direction: 'tail' } },
  { method: 'agentSession.conversationOutline', params: { sessionId: SESSION } },
  { method: 'agentSession.item', params: { sessionId: SESSION, itemId: 'item-1' } },
  {
    method: 'agentSession.turnBehavior',
    params: { sessionId: SESSION, turnId: 'turn-1', pair: null }
  },
  {
    method: 'agentSession.turnSource',
    params: {
      sessionId: SESSION,
      turnId: 'turn-1',
      pair: { fromTree: 'a'.repeat(40), toTree: 'b'.repeat(40) },
      side: 'after',
      path: 'src/a.ts',
      line: 1,
      endLine: 2
    }
  },
  {
    method: 'agentSession.turnDiff',
    params: { sessionId: SESSION, turnId: 'turn-1', path: 'src/a.ts' }
  },
  {
    method: 'agentSession.turnRevert',
    params: {
      envelope: envelope(),
      turnId: 'turn-1',
      targets: [{ kind: 'delete-created', path: 'src/a.ts' }]
    }
  },
  { method: 'agentSession.freshStartPreview', params: { sessionId: SESSION } },
  {
    method: 'agentSession.freshStart',
    params: { envelope: envelope(), previewId: 'preview-1' }
  },
  { method: 'agentSession.turnUndoPreview', params: { sessionId: SESSION, turnId: 'turn-1' } },
  {
    method: 'agentSession.turnUndo',
    params: { envelope: envelope(), turnId: 'turn-1', previewId: 'preview-1' }
  },
  {
    method: 'agentSession.candidateCheckpoints',
    params: { sessionId: SESSION, objectiveRevision: 'rev-1' }
  },
  {
    method: 'agentSession.candidateCheckpointRecord',
    params: { sessionId: SESSION, objectiveRevision: 'rev-1' }
  },
  {
    method: 'agentSession.candidateCheckpointPromote',
    params: {
      sessionId: SESSION,
      objectiveRevision: 'rev-1',
      candidate: 1
    }
  },
  {
    method: 'agentSession.candidateCheckpointPreview',
    params: { sessionId: SESSION, objectiveRevision: 'rev-1', candidate: 1 }
  },
  {
    method: 'agentSession.candidateCheckpointRestore',
    params: {
      envelope: envelope(),
      objectiveRevision: 'rev-1',
      candidate: 1,
      previewId: 'preview-1'
    }
  },
  {
    method: 'agentSession.candidateCheckpointExport',
    params: { sessionId: SESSION, objectiveRevision: 'rev-1', candidate: 1 }
  },
  {
    method: 'agentSession.candidateCheckpointExports',
    params: { sessionId: SESSION, objectiveRevision: 'rev-1' }
  },
  {
    method: 'agentSession.candidateCheckpointExportCleanup',
    params: { sessionId: SESSION, exportId: 'export-1' }
  },
  {
    method: 'agentSession.candidateCheckpointObjective',
    params: { sessionId: SESSION }
  },
  {
    method: 'agentSession.candidateCheckpointObjectiveSet',
    params: { sessionId: SESSION, expectedCurrent: null }
  },
  { method: 'agentSession.context', params: { sessionId: SESSION } },
  {
    method: 'agentSession.contextChange',
    params: { sessionId: SESSION, change: { kind: 'unpin', id: 'pin-1', revision: '1' } }
  },
  { method: 'agentSession.knowledge', params: { sessionId: SESSION } },
  {
    method: 'agentSession.knowledgeChange',
    params: { sessionId: SESSION, change: { kind: 'delete', id: 'kn_entry-01' } }
  },
  { method: 'agentSession.view.get', params: { sessionId: SESSION, viewId: 'view-1' } },
  { method: 'agentSession.subscribe', params: { sessionId: SESSION } },
  { method: 'agentSession.hold', params: { sessionId: SESSION, holderId: 'surface-1' } },
  { method: 'agentSession.reveal', params: { sessionId: SESSION } },
  { method: 'agentSession.regenerateName', params: { sessionId: SESSION } },
  { method: 'agentSession.subscribeStatus', params: null }
] as const
