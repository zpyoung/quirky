/** The structured agent-session methods (and chat attachment uploads) a phone may call; spread into the execution-host routes. */
export const MOBILE_AGENT_SESSION_RPC_METHODS = [
  'agentSession.createSupport',
  'agentSession.create',
  'agentSession.ensure',
  'agentSession.reveal',
  'agentSession.send',
  'agentSession.cancel',
  'agentSession.continueInterrupted',
  'agentSession.rewind',
  'agentSession.undoRewind',
  'agentSession.queuedMessageSend',
  'agentSession.queuedMessageDelete',
  'agentSession.queuedMessageUpdate',
  'agentSession.queuedMessageEditHold',
  'agentSession.queuedMessagesResume',
  'agentSession.queuedMessagesSendAll',
  'agentSession.close',
  'agentSession.respondToApproval',
  'agentSession.respondToQuestion',
  'agentSession.setOption',
  'agentSession.handoffStatus',
  'agentSession.options',
  'agentSession.modelCatalog',
  'agentSession.conversationCommand',
  'agentSession.commands',
  'agentSession.readSkillFile',
  'agentSession.history',
  // What the chat's project has learned, and a person's say in it.
  'agentSession.knowledge',
  'agentSession.knowledgeChange',
  'agentSession.fork',
  'agentSession.currentRequests',
  'agentSession.subscribe',
  'agentSession.unsubscribe',
  // Every session's status on one stream: the phone's chat reads the host's "Stopping…" from it.
  'agentSession.subscribeStatus',
  // This host's agent health, read once by the phone's harness picker.
  'agentSession.subscribeAvailability',
  // Move a chat to another harness in place.
  'agentSession.switchHarness',
  // One visual from the chat's own scratch folder, for the transcript's `::quirky-visual` lines.
  'agentSession.readVisual',
  // One item whole, for "Show full output" and "Show full message".
  'agentSession.item',
  // Take back Pi's own edits in one turn: what that would do, and doing it.
  'agentSession.turnUndoPreview',
  'agentSession.turnUndo',
  // Pi candidate checkpoints for this chat: list, pin, promote, preview and restore.
  'agentSession.candidateCheckpoints',
  'agentSession.candidateCheckpointRecord',
  'agentSession.candidateCheckpointPromote',
  'agentSession.candidateCheckpointPreview',
  'agentSession.candidateCheckpointRestore',
  // Disposable copies of a candidate, and removing them.
  'agentSession.candidateCheckpointExport',
  'agentSession.candidateCheckpointExports',
  'agentSession.candidateCheckpointExportCleanup',
  // The host's current objective revision for this chat, and starting a new one.
  'agentSession.candidateCheckpointObjective',
  'agentSession.candidateCheckpointObjectiveSet',
  // Go on with a stalled chat's request in a new chat: what that would carry over, and doing it.
  'agentSession.freshStartPreview',
  'agentSession.freshStart',
  // What a turn's changes do to the code's behavior, as text. It names only files the turn shows.
  'agentSession.turnBehavior',
  // A file the phone attaches to a chat, stored on this host; the agent sees only the host path.
  'agentSessionAttachment.uploadStart',
  'agentSessionAttachment.uploadAppend',
  'agentSessionAttachment.uploadCommit',
  'agentSessionAttachment.uploadAbort',
  'agentSessionAttachment.read',
  // The person's answer to a decision card. Publishing one stays the agent's own.
  'agentSession.view.reply',
  'agentSession.workflow.act',
  'agentSession.workflow.artifact',
  'agentSession.workflow.exit',
  'agentSession.workflow.read',
  // The owner's side of consults and debates. The lead's `start`, `wait` and `openPoint` are
  // session-caller-only and never a phone's.
  'agentSession.consult.ownerSend',
  'agentSession.consult.retry',
  'agentSession.consult.stopPeer',
  'agentSession.consult.startFresh',
  'agentSession.consult.markOpen',
  'agentSession.consult.resolve',
  'agentSession.consult.continueToLead',
  'agentSession.consult.debate.start',
  'agentSession.consult.debate.control',
  'agentSession.consult.debate.destinations',
  'agentSession.consult.debate.export',
  'agentSession.consult.roster',
  // No-ops on a current host; kept until MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION passes the
  // mobile builds that still call them.
  'agentSession.hold',
  'agentSession.release'
] as const
