import { expect } from 'vitest'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../src/shared/agent-session-current-requests-capability'
import { AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session-runtime-capabilities'

export const SESSION = 'session-alpha'
export const WORKSPACE = 'workspace-1'
export const THREAD = '019fd532-7c11-7a90-b6de-4e1a2c3d5f60'
export const NOW = 1_800_000_000_000
export const ATTENTION_READ = {
  sessionId: SESSION,
  observedCursor: { epoch: 'attention-epoch', sequence: 7 }
} as const
export const REWIND_METHOD = 'agentSession.rewind'
export const FORK_METHOD = 'agentSession.fork'
export const CONVERSATION_OUTLINE_METHOD = 'agentSession.conversationOutline'
export const ITEM_DETAIL_METHOD = 'agentSession.item'
export const STATUS_FEED_METHOD = 'agentSession.subscribeStatus'
export const TURN_COMPLETION_FEED_METHOD = 'agentSession.subscribeTurnCompletions'

/** Every method the structured surface publishes: the host method it must reach,
 *  and the result it must hand back. A gate that hides one method and leaks
 *  another is the bug; so is a method that is registered and answers with an
 *  error, which is why `result` is declared per method rather than inferred from
 *  "did not say method_not_found". `result` is omitted only where the method
 *  legitimately answers with no reply at all. */
// The in-chat agent verbs (`quirky view`, `quirky plugin chat`) answer only the chat they run in.
const IN_CHAT_ONLY = 'acts only on the chat it runs in'
// `quirky consult` answers a chat's own shell; the owner's consult writes refuse an agent client.
const CONSULT_IN_CHAT_ONLY = 'quirky consult runs inside a Quirky chat'
const CONSULT_OWNER_ONLY = 'Only the owner can do this'

export const STRUCTURED_CALLS: {
  method: string
  hostMethod: string | null
  clientCapability?: string
  result?: Record<string, unknown>
  refusal?: string
}[] = [
  { method: 'agentSession.createSupport', hostMethod: null, result: { supported: true } },
  {
    method: 'agentSession.create',
    hostMethod: 'attach',
    result: { ok: true, replayed: false, value: { sessionId: SESSION } }
  },
  {
    method: 'agentSession.ensure',
    hostMethod: 'attach',
    result: { ok: true, replayed: false, value: { sessionId: SESSION } }
  },
  {
    method: 'agentSession.conversationCommand',
    hostMethod: 'conversationCommand',
    result: { ok: true, value: { command: 'compact', state: 'completed' } }
  },
  { method: 'agentSession.send', hostMethod: 'send', result: { ok: true, replayed: false } },
  { method: 'agentSession.cancel', hostMethod: 'cancel', result: { ok: true, replayed: false } },
  // Draft mutations for mid-turn queueing. Methods exist ahead of the
  // capability's advertisement; only capability-gated clients ever call them.
  {
    method: 'agentSession.queuedMessageSend',
    hostMethod: 'queuedMessageSend',
    result: { ok: true, replayed: false }
  },
  {
    method: 'agentSession.queuedMessageDelete',
    hostMethod: 'queuedMessageDelete',
    result: { ok: true, replayed: false }
  },
  {
    method: 'agentSession.queuedMessagesResume',
    hostMethod: 'queuedMessagesResume',
    result: { ok: true, replayed: false }
  },
  {
    method: 'agentSession.queuedMessagesSendAll',
    hostMethod: 'queuedMessagesSendAll',
    result: { ok: true, replayed: false }
  },
  // Editing a queued card in place. Clients call these only on a host advertising
  // `agent-session.queued-message-edit.v1`; an older host answers `method_not_found`.
  {
    method: 'agentSession.queuedMessageUpdate',
    hostMethod: 'queuedMessageUpdate',
    result: { ok: true, replayed: false }
  },
  {
    method: 'agentSession.queuedMessageEditHold',
    hostMethod: 'queuedMessageEditHold',
    result: { status: 'held' }
  },
  {
    method: REWIND_METHOD,
    hostMethod: 'rewind',
    result: { ok: true, replayed: false, value: { itemId: 'item-1', epoch: 'rewound-epoch' } }
  },
  {
    method: 'agentSession.undoRewind',
    hostMethod: 'undoRewind',
    result: { ok: false, reason: 'undo-unavailable' }
  },
  {
    method: 'agentSession.rewindCheckpoint',
    hostMethod: 'checkRewindCheckpoint',
    result: { canRestoreFiles: false, reason: 'no-checkpoint' }
  },
  {
    method: 'agentSession.undoRewindFiles',
    hostMethod: 'undoRewindFiles',
    result: { ok: false, reason: 'checkpoint-unavailable' }
  },
  { method: 'agentSession.close', hostMethod: 'close', result: { ok: true } },
  {
    method: 'agentSession.sleepWorkspace',
    hostMethod: 'sleepWorkspace',
    result: { stoppedSessionIds: [] }
  },
  {
    method: 'agentSession.respondToApproval',
    hostMethod: 'respondToPrompt',
    result: { ok: true, replayed: false }
  },
  {
    method: 'agentSession.respondToQuestion',
    hostMethod: 'respondToPrompt',
    result: { ok: true, replayed: false }
  },
  {
    method: 'agentSession.setOption',
    hostMethod: 'setOption',
    result: { ok: true, replayed: false }
  },
  {
    method: 'agentSession.handoffStatus',
    hostMethod: 'handoffStatus',
    result: { owner: 'native' }
  },
  {
    method: 'agentSession.options',
    hostMethod: 'readOptions',
    result: { current: { model: 'gpt-live' } }
  },
  {
    method: 'agentSession.modelCatalog',
    hostMethod: 'modelCatalog',
    result: { origin: 'unknown' }
  },
  {
    method: 'agentSession.commands',
    hostMethod: 'readCommands',
    result: { commands: [{ name: 'clear', kind: 'command' }] }
  },
  {
    method: 'agentSession.reveal',
    hostMethod: 'revealSession',
    result: { ok: true, sessionId: SESSION, workspaceId: WORKSPACE, agent: 'codex', readable: true }
  },
  // A chat's visual, read from the host's own record and state directory. A bare addition: an older
  // host answers `method_not_found` and the client shows the visual as unavailable. The stub host
  // holds no record, so the typed refusal is the declared answer.
  {
    method: 'agentSession.readVisual',
    hostMethod: null,
    result: { ok: false, error: 'session_not_found' }
  },
  // A no-op on a host that starts an agent only for work; it still builds the host.
  { method: 'agentSession.hold', hostMethod: null, result: { held: true } },
  // The restart-resume surface. Bare additions, not capability-negotiated: an RPC method's
  // absence is explicit (`method_not_found`), which the old-dispatcher case below asserts, so a
  // newer client learns it during negotiation instead of by being met with silence.
  {
    method: 'agentSession.restartResumable',
    hostMethod: 'restartResumableList',
    result: { sessions: [] }
  },
  {
    method: 'agentSession.restartResumableDismiss',
    hostMethod: 'restartResumableDismiss',
    result: { dismissed: 0 }
  },
  // Reattaching alone is nothing now, so this answers that nothing was resumed.
  { method: 'agentSession.restartResume', hostMethod: null, result: { results: [] } },
  {
    method: 'agentSession.restartContinue',
    hostMethod: 'restartContinueAll',
    result: { resumed: [], continued: [] }
  },
  // Continue on a reply an Quirky stop cut off. Clients call it only on a host advertising it.
  {
    method: 'agentSession.continueInterrupted',
    hostMethod: 'continueInterrupted',
    result: { sessionId: SESSION, outcome: 'superseded' }
  },
  // Name a chat again after naming failed. Clients call it only on a host advertising
  // `agent-session.structured.regenerate-name.v1`; an older host answers `method_not_found`.
  {
    method: 'agentSession.regenerateName',
    hostMethod: 'regenerateConversationName',
    result: { accepted: true }
  },
  { method: 'agentSession.release', hostMethod: null, result: { released: true } },
  {
    method: 'agentSession.history',
    hostMethod: 'history',
    result: { ok: true, page: { items: [] } }
  },
  {
    method: 'agentSession.currentRequests',
    hostMethod: 'readCurrentRequests',
    clientCapability: AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
    result: { json: '[]', nextCursor: null }
  },
  {
    method: CONVERSATION_OUTLINE_METHOD,
    hostMethod: 'journalSnapshot',
    result: { sessionId: SESSION, entries: [], omittedEntries: 0 }
  },
  {
    method: ITEM_DETAIL_METHOD,
    hostMethod: 'journalSnapshot',
    result: { item: null }
  },
  // A subscription that opens with nothing to say answers with no reply at all,
  // so reaching the host is the only signal that the gate opened.
  { method: 'agentSession.subscribe', hostMethod: 'subscribe' },
  // The status feed opens with a snapshot of every session, so its first reply is the contract.
  {
    method: STATUS_FEED_METHOD,
    hostMethod: 'subscribeStatus',
    result: { type: 'snapshot', sessions: [] }
  },
  // Opens with nothing for the same reason `agentSession.subscribe` does, and unlike the status
  // feed above: a completion is an edge that has already passed, not state a late subscriber
  // needs. Reaching the host is the only signal that the gate opened.
  {
    method: TURN_COMPLETION_FEED_METHOD,
    hostMethod: 'subscribeTurnCompletions'
  },
  // A subagent with nothing to say yet sends no frame, so reaching the host is the only signal.
  {
    method: 'agentSession.subscribeSubagentTranscript',
    hostMethod: 'subscribeSubagentTranscript'
  },
  // Reading a chat retires the phone alerts its host pushed, through the runtime's own store, so
  // its reply is the only signal that the gate opened.
  {
    method: 'agentSession.acknowledgeAttention',
    hostMethod: null,
    result: { acknowledged: true }
  },
  // Teardown runs through the runtime's subscription registry rather than the
  // host, so its reply is the only signal that the gate opened.
  { method: 'agentSession.unsubscribe', hostMethod: null, result: { unsubscribed: true } },
  // The host's registered agents, each with its declared capability record. Builds before
  // #25845 read them from the installed host; later ones from the registrations that host is
  // built from, so they answer without installing it. Either way Codex is listed.
  {
    method: 'agentSession.agents',
    hostMethod: null,
    result: { agents: expect.arrayContaining([expect.objectContaining({ agent: 'codex' })]) }
  },
  // Answered from the runtime's shared availability resource, not the host, so the stub's first
  // generation is the only signal that the gate opened.
  {
    method: 'agentSession.subscribeAvailability',
    hostMethod: null,
    result: { type: 'availability', agents: [] }
  },
  // Surfaces added after the cross-version gate was last extended. Bare additions: an older host
  // answers `method_not_found` and the client treats the feature as unavailable. `refusal` marks a
  // method whose declared answer against this stub host is a typed refusal.
  // The legacy shape still uses this method; completed forks and side questions extend its params.
  { method: FORK_METHOD, hostMethod: 'getRecord', result: { ok: false, reason: 'failed' } },
  {
    method: 'agentSession.queuedMessageMove',
    hostMethod: 'queuedMessageMove',
    result: { ok: true, replayed: false }
  },
  {
    method: 'agentSession.switchHarness',
    hostMethod: 'switchHarness',
    result: { ok: false, refusal: { code: 'agent_session_conflict' } }
  },
  {
    method: 'agentSession.turnRevert',
    hostMethod: 'turnRevert',
    result: {
      ok: true,
      replayed: false,
      fence: 1,
      cursor: { epoch: 'epoch-a', sequence: 2 },
      value: { ok: true, files: [{ path: 'src/a.ts', state: 'reverted' }] }
    }
  },
  {
    method: 'agentSession.freshStartPreview',
    hostMethod: 'previewFreshStart',
    result: { ok: true, previewId: 'preview-1', isWorking: false, kept: [], left: [] }
  },
  {
    method: 'agentSession.freshStart',
    hostMethod: 'startFresh',
    result: { ok: true, sessionId: 'pi_fresh', agent: 'pi' }
  },
  {
    method: 'agentSession.turnUndoPreview',
    hostMethod: 'previewTurnUndo',
    result: { ok: true, previewId: 'preview-1', files: [], otherWriters: [] }
  },
  {
    method: 'agentSession.turnUndo',
    hostMethod: 'undoTurn',
    result: {
      ok: true,
      replayed: false,
      fence: 1,
      cursor: { epoch: 'epoch-a', sequence: 2 },
      value: { ok: true, files: [{ path: 'src/a.ts', state: 'undone' }] }
    }
  },
  // Pi candidate checkpoints. Guarded by their own capability: a client without it is told the
  // surface is unsupported and reaches no host method, and an older host answers
  // `method_not_found` during negotiation rather than by silence.
  {
    method: 'agentSession.candidateCheckpoints',
    hostMethod: 'listCandidateCheckpoints',
    clientCapability: AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
    result: { candidates: [], restores: [], epoch: 0 }
  },
  {
    method: 'agentSession.candidateCheckpointRecord',
    hostMethod: 'recordCandidateCheckpoint',
    clientCapability: AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
    result: {
      ok: true,
      candidate: {
        reference: {
          version: 1,
          sessionId: SESSION,
          workspaceId: WORKSPACE,
          objectiveRevision: 'rev-1',
          candidate: 1,
          input: 'tree-1',
          epoch: 0
        },
        at: 1,
        roles: ['baseline', 'current'],
        restoredFrom: null,
        verification: null,
        recovery: { state: 'full', reasons: [] }
      }
    }
  },
  {
    method: 'agentSession.candidateCheckpointPromote',
    hostMethod: 'promoteCandidateCheckpoint',
    clientCapability: AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
    result: {
      ok: true,
      candidate: {
        reference: {
          version: 1,
          sessionId: SESSION,
          workspaceId: WORKSPACE,
          objectiveRevision: 'rev-1',
          candidate: 1,
          input: 'tree-1',
          epoch: 0
        },
        at: 1,
        roles: ['current', 'best'],
        restoredFrom: null,
        verification: { ref: 'check-plan:tree-1', status: 'passed', input: 'tree-1', at: 1 },
        recovery: { state: 'full', reasons: [] }
      }
    }
  },
  {
    method: 'agentSession.candidateCheckpointPreview',
    hostMethod: 'previewCandidateCheckpoint',
    clientCapability: AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
    result: {
      ok: true,
      previewId: 'preview-1',
      reference: {
        version: 1,
        sessionId: SESSION,
        workspaceId: WORKSPACE,
        objectiveRevision: 'rev-1',
        candidate: 1,
        input: 'tree-1',
        epoch: 0
      },
      files: [],
      diff: '',
      diffTruncated: false,
      losses: [],
      outstanding: [],
      recovery: { state: 'full', reasons: [] }
    }
  },
  {
    method: 'agentSession.candidateCheckpointRestore',
    hostMethod: 'restoreCandidateCheckpoint',
    clientCapability: AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
    result: {
      ok: true,
      replayed: false,
      fence: 1,
      cursor: { epoch: 'epoch-a', sequence: 2 },
      value: { ok: true, files: [{ path: 'src/a.ts', state: 'restored' }] }
    }
  },
  // Disposable copies negotiate on the checkpoint capability (export support is host-advertised only): a host that
  // predates export answers these unsupported, and an older host answers method_not_found.
  {
    method: 'agentSession.candidateCheckpointExport',
    hostMethod: 'exportCandidateCheckpoint',
    clientCapability: AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
    result: {
      ok: true,
      export: {
        id: 'export-1',
        candidate: 1,
        path: '/tmp/quirky-pi-candidate-export-a/workspace',
        at: 1,
        cleanedAt: null
      }
    }
  },
  {
    method: 'agentSession.candidateCheckpointExports',
    hostMethod: 'listCandidateExports',
    clientCapability: AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
    result: { exports: [] }
  },
  {
    method: 'agentSession.candidateCheckpointExportCleanup',
    hostMethod: 'cleanupCandidateExport',
    clientCapability: AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
    result: { ok: true }
  },
  {
    method: 'agentSession.candidateCheckpointObjective',
    hostMethod: 'getCandidateCheckpointObjective',
    clientCapability: AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
    result: {
      current: { revision: 'rev-1', label: null, seq: 1, at: 1 },
      objectives: [{ revision: 'rev-1', label: null, seq: 1, at: 1 }]
    }
  },
  {
    method: 'agentSession.candidateCheckpointObjectiveSet',
    hostMethod: 'setCandidateCheckpointObjective',
    clientCapability: AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
    result: {
      ok: true,
      objective: { revision: 'host-obj-1', label: null, seq: 1, at: 1 }
    }
  },
  { method: 'agentSession.view.open', hostMethod: null, refusal: IN_CHAT_ONLY },
  { method: 'agentSession.view.update', hostMethod: null, refusal: IN_CHAT_ONLY },
  { method: 'agentSession.view.patch', hostMethod: null, refusal: IN_CHAT_ONLY },
  { method: 'agentSession.view.close', hostMethod: null, refusal: IN_CHAT_ONLY },
  { method: 'agentSession.view.get', hostMethod: null, refusal: IN_CHAT_ONLY },
  { method: 'agentSession.view.reply', hostMethod: null, refusal: CONSULT_OWNER_ONLY },
  { method: 'agentSession.workflow.act', hostMethod: null, refusal: CONSULT_OWNER_ONLY },
  { method: 'agentSession.workflow.artifact', hostMethod: null, refusal: CONSULT_OWNER_ONLY },
  { method: 'agentSession.workflow.exit', hostMethod: null, refusal: CONSULT_OWNER_ONLY },
  { method: 'agentSession.workflow.read', hostMethod: null, refusal: CONSULT_OWNER_ONLY },
  { method: 'agentSession.workflow.tool', hostMethod: null, refusal: IN_CHAT_ONLY },
  ...['start', 'wait', 'openPoint', 'stopPeer', 'roster'].map((name) => ({
    method: `agentSession.consult.${name}`,
    hostMethod: null,
    refusal: CONSULT_IN_CHAT_ONLY
  })),
  ...[
    'ownerSend',
    'retry',
    'startFresh',
    'markOpen',
    'resolve',
    'continueToLead',
    'debate.start',
    'debate.control',
    'debate.destinations',
    'debate.export'
  ].map((name) => ({
    method: `agentSession.consult.${name}`,
    hostMethod: null,
    refusal: CONSULT_OWNER_ONLY
  })),
  {
    method: 'agentSession.readSkillFile',
    hostMethod: 'readSharedSkillLaunch',
    refusal: 'not_found'
  },
  {
    method: 'agentSession.turnBehavior',
    hostMethod: 'readItemBody',
    result: {
      version: 1,
      turnId: 'turn-1',
      pair: null,
      behavior: { state: 'unavailable', reason: 'versions-gone' }
    }
  },
  {
    method: 'agentSession.turnSource',
    hostMethod: 'readItemBody',
    result: { ok: false }
  },
  {
    method: 'agentSession.context',
    hostMethod: 'readContext',
    result: { standing: { state: 'unsupported' }, entries: [] }
  },
  {
    method: 'agentSession.contextChange',
    hostMethod: 'changeContext',
    result: { ok: false, reason: 'changed' }
  },
  { method: 'agentSession.knowledge', hostMethod: null, refusal: CONSULT_OWNER_ONLY },
  { method: 'agentSession.knowledgeChange', hostMethod: null, refusal: CONSULT_OWNER_ONLY },
  {
    method: 'agentSession.turnDiff',
    hostMethod: 'readItemBody',
    result: { ok: false, reason: 'gone' }
  }
]
