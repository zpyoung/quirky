import {
  AGENT_SESSION_CONVERSATION_STOP_RUNTIME_CAPABILITY,
  AGENT_SESSION_ITEM_DETAIL_RUNTIME_CAPABILITY,
  AGENT_SESSION_PROMPT_CANCEL_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_COMMANDS_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGE_EDIT_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGE_IMAGE_EDIT_RUNTIME_CAPABILITY,
  AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY,
  AGENT_SESSION_REPEATED_STOP_RUNTIME_CAPABILITY
} from '../../../src/shared/protocol-version'
import {
  AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY,
  AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-session-create-capabilities'
import { AGENT_SESSION_PERMISSION_MODES_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session-permission-modes-capability'
import {
  AGENT_SESSION_ATTACHMENT_RANGES_CAPABILITY,
  AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
  AGENT_SESSION_INTERACTION_MODE_RUNTIME_CAPABILITY,
  AGENT_SESSION_KNOWLEDGE_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUE_SEND_ALL_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_CONVERSATION_CONTROL_CAPABILITY,
  AGENT_SESSION_QUEUED_AGENT_RUNTIME_CAPABILITY,
  AGENT_SESSION_REWIND_UNDO_RUNTIME_CAPABILITY,
  AGENT_SESSION_SWITCH_HARNESS_RUNTIME_CAPABILITY,
  AGENT_SESSION_TURN_BEHAVIOR_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-session-runtime-capabilities'
import { AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY } from '../../../src/shared/native-chat-shared-skills'
import { AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY } from '../../../src/shared/consult/consult-capability'
import { PLUGIN_AGENTS_RUNTIME_CAPABILITY } from '../../../src/shared/structured-agent-session-surface-capabilities'
import { viewInteractionSupport } from '../../../src/shared/agent-session-view-reply-capabilities'
import { NEEDS_YOU_CHAT_PROMPTS_CAPABILITY } from '../../../src/shared/avatar/avatar-capability'

/** Structured-session features the connected host advertised; null until the status probe answers. */
export type StructuredAgentSessionHostSupport = {
  promptCancel: boolean
  needsYouChatPrompts?: true
  questionAnswers: boolean
  /** Mid-turn sends queue as host-held drafts; an older host keeps today's immediate path. */
  queuedMessages: boolean
  /** A /compact sent while the agent works waits as a card; an older host refuses it. */
  queuedCommands: boolean
  /** Absent on older hosts: queued Edit uses the legacy composer copy there. */
  queuedMessageEdit?: boolean
  /** Save may replace a queued card's images; an older host edits its text only. */
  queuedMessageImageEdit?: boolean
  queueSendAll?: boolean
  queuedAgent?: boolean
  /** The host publishes every session's status on one stream. A host from before phones could
   *  read it refuses the call, which reads the same as its absence. */
  statusFeed: boolean
  /** A Stop that stopped nothing adds no row, so a repeated Stop is quiet. */
  quietRepeatedStop: boolean
  /** A send may carry the model and effort its turn runs on. */
  sendOptions: boolean
  /** A Stop naming no turn stops what the chat has in flight; an older host needs the turn. */
  conversationStop: boolean
  /** The host applies each chat's permission mode; 1.4.225–1.4.226 do without advertising it. */
  permissionModes: boolean
  interactionMode?: boolean
  /** The host keeps long output whole and serves it with `agentSession.item`. */
  itemDetail: boolean
  /** The phone may upload files into the host's chat attachment store. */
  phoneAttachments: boolean
  attachmentRanges?: boolean
  /** A chat may move to another harness in place; absent reads as an older host. */
  switchHarness?: boolean
  /** A send may name the skills it picked; absent reads as an older host, which refuses the field. */
  sendSkills?: boolean
  hostAccountSwitch?: boolean
  /** The host merges the shared skill catalog and translates a picked skill for every engine. */
  sharedSkills?: boolean
  /** The host serves `agentSession.consult.*`: `@@`, `/debate` and the consult rows act. */
  consult?: boolean
  rewindUndo?: boolean
  /** The host serves what a chat's project has learned, and takes a person's say in it. */
  projectKnowledge?: true
  phoneConversationControl?: boolean
  /** The host runs plugin agents, so it says why one can't run and when its list changes. */
  pluginAgents?: true
  /** The host says how a turn's changes behave. */
  turnBehavior?: true
  /** The host takes the answer to a decision card; without it a decision is only shown. */
  viewReplies?: true
  /** The host serves a chat's Pi candidate checkpoints: list, pin, preview and restore. */
  candidateCheckpoints?: true
  /** The host also copies candidates out to disposable folders and cleans them up. */
  candidateExports?: true
  /** The host serves its current objective revision for a chat's candidates. */
  candidateObjective?: true
}

export function structuredAgentSessionHostSupport(
  capabilities: readonly string[]
): StructuredAgentSessionHostSupport {
  return {
    promptCancel: capabilities.includes(AGENT_SESSION_PROMPT_CANCEL_RUNTIME_CAPABILITY),
    ...(capabilities.includes(NEEDS_YOU_CHAT_PROMPTS_CAPABILITY)
      ? { needsYouChatPrompts: true }
      : {}),
    questionAnswers: capabilities.includes(AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY),
    queuedMessages: capabilities.includes(AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY),
    queuedCommands: capabilities.includes(AGENT_SESSION_QUEUED_COMMANDS_RUNTIME_CAPABILITY),
    queuedMessageEdit: capabilities.includes(AGENT_SESSION_QUEUED_MESSAGE_EDIT_RUNTIME_CAPABILITY),
    queuedMessageImageEdit: capabilities.includes(
      AGENT_SESSION_QUEUED_MESSAGE_IMAGE_EDIT_RUNTIME_CAPABILITY
    ),
    queueSendAll: capabilities.includes(AGENT_SESSION_QUEUE_SEND_ALL_RUNTIME_CAPABILITY),
    ...(capabilities.includes(AGENT_SESSION_QUEUED_AGENT_RUNTIME_CAPABILITY)
      ? { queuedAgent: true }
      : {}),
    statusFeed: capabilities.includes(AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY),
    quietRepeatedStop: capabilities.includes(AGENT_SESSION_REPEATED_STOP_RUNTIME_CAPABILITY),
    sendOptions: capabilities.includes(AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY),
    conversationStop: capabilities.includes(AGENT_SESSION_CONVERSATION_STOP_RUNTIME_CAPABILITY),
    permissionModes: capabilities.includes(AGENT_SESSION_PERMISSION_MODES_RUNTIME_CAPABILITY),
    interactionMode: capabilities.includes(AGENT_SESSION_INTERACTION_MODE_RUNTIME_CAPABILITY),
    itemDetail: capabilities.includes(AGENT_SESSION_ITEM_DETAIL_RUNTIME_CAPABILITY),
    phoneAttachments: capabilities.includes(AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY),
    ...(capabilities.includes(AGENT_SESSION_ATTACHMENT_RANGES_CAPABILITY)
      ? { attachmentRanges: true }
      : {}),
    switchHarness: capabilities.includes(AGENT_SESSION_SWITCH_HARNESS_RUNTIME_CAPABILITY),
    rewindUndo: capabilities.includes(AGENT_SESSION_REWIND_UNDO_RUNTIME_CAPABILITY),
    ...(capabilities.includes(AGENT_SESSION_PHONE_CONVERSATION_CONTROL_CAPABILITY)
      ? { phoneConversationControl: true }
      : {}),
    ...(capabilities.includes(AGENT_SESSION_KNOWLEDGE_RUNTIME_CAPABILITY)
      ? { projectKnowledge: true }
      : {}),
    ...(capabilities.includes(PLUGIN_AGENTS_RUNTIME_CAPABILITY) ? { pluginAgents: true } : {}),
    ...(capabilities.includes(AGENT_SESSION_TURN_BEHAVIOR_RUNTIME_CAPABILITY)
      ? { turnBehavior: true }
      : {}),
    ...(viewInteractionSupport(capabilities) === 'reply' ? { viewReplies: true } : {}),
    ...(capabilities.includes(AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY)
      ? { candidateCheckpoints: true as const }
      : {}),
    ...(capabilities.includes(AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY)
      ? { candidateExports: true as const }
      : {}),
    ...(capabilities.includes(AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY)
      ? { candidateObjective: true as const }
      : {}),
    sendSkills: capabilities.includes(AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY),
    sharedSkills: capabilities.includes(AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY),
    consult: capabilities.includes(AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY)
  }
}

/** A relaying desktop refuses a phone any call its own build does not know. */
export function relayedAgentSessionHostSupport(
  {
    phoneConversationControl,
    projectKnowledge,
    turnBehavior,
    candidateCheckpoints,
    candidateExports,
    candidateObjective,
    viewReplies,
    ...support
  }: StructuredAgentSessionHostSupport,
  desktopCapabilities: readonly string[] = []
): StructuredAgentSessionHostSupport {
  const desktop = structuredAgentSessionHostSupport(desktopCapabilities)
  // Every build with views relays an answer; `view-replies` is only whether its own chats take one.
  const relaysAnswers = viewInteractionSupport(desktopCapabilities) !== 'none'
  return {
    ...support,
    ...(phoneConversationControl && desktop.phoneConversationControl
      ? { phoneConversationControl }
      : {}),
    ...(projectKnowledge && desktop.projectKnowledge ? { projectKnowledge } : {}),
    ...(turnBehavior && desktop.turnBehavior ? { turnBehavior } : {}),
    ...(candidateCheckpoints && desktop.candidateCheckpoints ? { candidateCheckpoints } : {}),
    ...(candidateExports && desktop.candidateExports ? { candidateExports } : {}),
    ...(candidateObjective && desktop.candidateObjective ? { candidateObjective } : {}),
    ...(viewReplies && relaysAnswers ? { viewReplies } : {})
  }
}
