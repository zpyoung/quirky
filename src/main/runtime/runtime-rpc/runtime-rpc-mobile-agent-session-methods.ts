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
  // The owner's last seen reply, shared with every device so the unread line agrees.
  'agentSession.readPosition',
  'agentSession.markRead',
  // A file the phone attaches to a chat, stored on this host; the agent sees only the host path.
  'agentSessionAttachment.uploadStart',
  'agentSessionAttachment.uploadAppend',
  'agentSessionAttachment.uploadCommit',
  'agentSessionAttachment.uploadAbort',
  'agentSessionAttachment.read',
  // The owner's side of a brainstorm. The agent's `step`, `status`, `decide`, `reply`, `mock` and
  // `spec` are session-caller-only and never a phone's.
  'agentSession.brainstorm.start',
  'agentSession.brainstorm.submit',
  'agentSession.brainstorm.draft',
  'agentSession.brainstorm.comment',
  'agentSession.brainstorm.change',
  'agentSession.brainstorm.confirmEdit',
  'agentSession.brainstorm.continue',
  'agentSession.brainstorm.remind',
  'agentSession.brainstorm.resume',
  'agentSession.brainstorm.readMock',
  'agentSession.brainstorm.readSpec',
  'agentSession.brainstorm.readDraft',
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
  'agentSession.consult.debate.saveDecision',
  'agentSession.consult.roster',
  // No-ops on a current host; kept until MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION passes the
  // mobile builds that still call them.
  'agentSession.hold',
  'agentSession.release'
] as const
