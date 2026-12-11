// Wire validation for `agentSession.*`.
//
// Strict objects throughout: zod drops unknown keys, and a silently dropped key
// is how a newer client's field becomes a different effect on an older host.
export {
  AcknowledgeAttentionParams,
  AgentsParams,
  AttachParams,
  AvailabilityParams,
  CancelParams,
  ConversationCommandParams,
  CreateIntentParams,
  CreateParams,
  CreateSupportParams,
  HandoffStatusParams,
  HistoryParams,
  HoldParams,
  JournalCursor,
  MarkReadParams,
  ModelCatalogParams,
  MutationEnvelope,
  OptionsParams,
  QueuedMessageActionParams,
  QueuedMessagesResumeParams,
  ReadPositionParams,
  RespondParams,
  RespondToQuestionParams,
  RestartResumableParams,
  RestartResumeParams,
  RewindCheckpointParams,
  RewindParams,
  SendParams,
  SleepWorkspaceParams,
  SessionId,
  SetOptionParams,
  SubscribeParams,
  SubscribeTurnCompletionsParams,
  UndoRewindFilesParams,
  UnsubscribeParams
} from '../../../../shared/rpc-contract/structured-agent-session-params'
export { ContinueInterruptedParams } from '../../../../shared/rpc-contract/structured-agent-session-continue-params'
export {
  QueuedMessageUpdateParams,
  QueuedMessageEditHoldParams
} from '../../../../shared/rpc-contract/structured-agent-session-queued-edit-params'
