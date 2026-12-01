// Every `agentSession.*` method with valid params, as tables the suites iterate. Adding a method
// means adding it to exactly one of these.

import {
  attachParams,
  envelope,
  sendParams,
  SESSION
} from './structured-agent-session-rpc.test-fixture'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session-mutation-envelope'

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
