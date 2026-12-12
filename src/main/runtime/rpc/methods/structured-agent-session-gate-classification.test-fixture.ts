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
  {
    method: 'agentSession.consult.debate.saveDecision',
    params: {
      ...lead,
      debateId: 'debate-1',
      title: 'Keep the lock',
      context: 'c',
      decision: 'd',
      consequences: 'q'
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
    method: 'agentSession.brainstorm.step',
    params: { envelope: envelope(), file: '/tmp/step.json' }
  },
  { method: 'agentSession.brainstorm.status', params: { envelope: envelope(), text: 'Reading' } },
  {
    method: 'agentSession.brainstorm.decide',
    params: { envelope: envelope(), file: '/tmp/d.json' }
  },
  {
    method: 'agentSession.brainstorm.reply',
    params: { envelope: envelope(), threadId: 'thread-1', text: 'Done' }
  },
  {
    method: 'agentSession.brainstorm.mock',
    params: {
      envelope: envelope(),
      file: '/tmp/mock.html',
      version: 1,
      screensFile: '/tmp/screens.json'
    }
  },
  {
    method: 'agentSession.brainstorm.spec',
    params: { envelope: envelope(), file: '/tmp/spec.md' }
  },
  { method: 'agentSession.brainstorm.start', params: { envelope: envelope(), idea: 'CSV export' } },
  {
    method: 'agentSession.brainstorm.submit',
    params: {
      envelope: envelope(),
      stepId: '0001',
      answer: { kind: 'approaches', pick: 'client-side' }
    }
  },
  {
    method: 'agentSession.brainstorm.draft',
    params: { envelope: envelope(), stepId: '0001', draft: { note: 'x' } }
  },
  {
    method: 'agentSession.brainstorm.comment',
    params: { envelope: envelope(), blockId: 'step:0001:q1', text: 'Why?' }
  },
  {
    method: 'agentSession.brainstorm.change',
    params: { envelope: envelope(), decisionId: 'columns', to: 'Every field' }
  },
  {
    method: 'agentSession.brainstorm.confirmEdit',
    params: { envelope: envelope(), stepId: '0002', decision: 'confirm' }
  },
  { method: 'agentSession.brainstorm.continue', params: { envelope: envelope() } },
  { method: 'agentSession.brainstorm.remind', params: { envelope: envelope() } },
  { method: 'agentSession.brainstorm.resume', params: { envelope: envelope() } },
  { method: 'agentSession.brainstorm.readMock', params: { sessionId: SESSION, version: 1 } },
  { method: 'agentSession.brainstorm.readSpec', params: { sessionId: SESSION } },
  {
    method: 'agentSession.brainstorm.readDraft',
    params: { sessionId: SESSION, stepId: '0001' }
  },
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
  { method: 'agentSession.readPosition', params: { sessionId: SESSION } },
  {
    method: 'agentSession.markRead',
    params: {
      sessionId: SESSION,
      position: { epoch: 'epoch', itemId: 'item-1', position: { sequence: 1, index: 0 } }
    }
  },
  {
    method: 'agentSession.turnDiff',
    params: { sessionId: SESSION, turnId: 'turn-1', path: 'src/a.ts' }
  },
  { method: 'agentSession.view.get', params: { sessionId: SESSION, viewId: 'view-1' } },
  { method: 'agentSession.subscribe', params: { sessionId: SESSION } },
  { method: 'agentSession.hold', params: { sessionId: SESSION, holderId: 'surface-1' } },
  { method: 'agentSession.reveal', params: { sessionId: SESSION } },
  { method: 'agentSession.regenerateName', params: { sessionId: SESSION } },
  { method: 'agentSession.subscribeStatus', params: null }
] as const
