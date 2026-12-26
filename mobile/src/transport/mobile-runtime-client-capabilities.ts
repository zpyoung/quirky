import { AGENT_SESSION_VIEW_CONTROLS_CLIENT_CAPABILITY } from '../../../src/shared/agent-session-view-reply-capabilities'
import { AGENT_SESSION_AGENT_DATA_CLIENT_CAPABILITY } from '../../../src/shared/agent-session-agent-data'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../src/shared/agent-session-current-requests-capability'
import { AGENT_SESSION_PROMPT_SUGGESTION_CLIENT_CAPABILITY } from '../../../src/shared/agent-session-prompt-suggestion'
import {
  AGENT_SESSION_PENDING_SEND_RESULT_RUNTIME_CAPABILITY,
  AGENT_STATUS_RESTORED_UNCONFIRMED_RUNTIME_CAPABILITY,
  AGENT_SESSION_TURN_ITEM_CAPABILITY,
  AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY,
  AGENT_SESSION_SWITCH_ITEM_CAPABILITY,
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_HOLD_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_HOST_ROWS_CLIENT_CAPABILITY
} from '../../../src/shared/protocol-version'
import {
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_TAB_CLOSED_CLIENT_CAPABILITY,
  AGENT_LAUNCH_UNSTARTED_TAB_CLIENT_CAPABILITY
} from '../../../src/shared/agent-launch-runtime-capability'
import { CHAT_WORKFLOW_CAPABILITY } from '../../../src/shared/plugins/chat-workflow'
import { AGENT_SESSION_CONSULT_ITEMS_CAPABILITY } from '../../../src/shared/consult/consult-capability'
import { AGENT_SESSION_OPTIONAL_MODEL_CLIENT_CAPABILITY } from '../../../src/shared/agent-session-optional-model-capability'
import {
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-session-runtime-capabilities'
import {
  ASK_SURFACE_CLIENT_CAPABILITY,
  ASK_WORKTREE_SURFACE_CLIENT_CAPABILITY
} from '../../../src/shared/fork-ask-question-tool/ask-question-capability'
import {
  AGENT_SESSION_SHARED_SKILL_CATALOG_CAPABILITY,
  AGENT_SESSION_SKILL_USE_ITEM_CAPABILITY
} from '../../../src/shared/native-chat-shared-skills'
import {
  AVATAR_REVIEWED_CHANGE_CAPABILITY,
  AVATAR_VERIFIED_HOLD_CAPABILITY
} from '../../../src/shared/avatar/avatar-capability'
import { remoteRuntimeClientCapabilities } from '../../../src/shared/remote-runtime-client-capabilities'
import { AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session-create-capabilities'
import { AGENT_SESSION_MENTION_ITEM_CAPABILITY } from '../../../src/shared/agent-session-mention-item'
import { AGENT_SESSION_REVIEW_CARDS_CAPABILITY } from '../../../src/shared/native-chat-review'
import {
  CURSOR_HERMES_CHAT_CAPABILITY,
  KIMI_COPILOT_CHAT_CAPABILITY,
  MERCURY_SUPERVISOR_CHAT_CAPABILITY,
  PLUGIN_AGENTS_CLIENT_CAPABILITY
} from '../../../src/shared/structured-agent-session-surface-capabilities'

export const MOBILE_RUNTIME_CLIENT_CAPABILITIES = remoteRuntimeClientCapabilities([
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
  AGENT_SESSION_PROMPT_SUGGESTION_CLIENT_CAPABILITY,
  AGENT_SESSION_PENDING_SEND_RESULT_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_HOLD_RUNTIME_CAPABILITY,
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  // Renders every agent the host lists (Grok, OpenCode, OMP, ...), not just Claude and Codex.
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  // Pi's confirm/select/input/editor dialogs arrive as the approval and question cards drawn here.
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  KIMI_COPILOT_CHAT_CAPABILITY,
  CURSOR_HERMES_CHAT_CAPABILITY,
  MERCURY_SUPERVISOR_CHAT_CAPABILITY,
  // The model picker reads an options report with no model (OMP, or a chat at rest) as unknown.
  AGENT_SESSION_OPTIONAL_MODEL_CLIENT_CAPABILITY,
  SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY,
  // Opts into the typed turn record; without it the host sends the legacy status carrier.
  AGENT_SESSION_TURN_ITEM_CAPABILITY,
  AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY,
  AGENT_SESSION_REVIEW_CARDS_CAPABILITY,
  CHAT_WORKFLOW_CAPABILITY,
  AGENT_SESSION_SWITCH_ITEM_CAPABILITY,
  AGENT_SESSION_CONSULT_ITEMS_CAPABILITY,
  // Draws the unified skill catalog's tags and notes, and the Used skill row.
  AGENT_SESSION_SHARED_SKILL_CATALOG_CAPABILITY,
  AGENT_SESSION_SKILL_USE_ITEM_CAPABILITY,
  // Draws `mention` items as pings and replies, not their status-row stand-ins.
  AGENT_SESSION_MENTION_ITEM_CAPABILITY,
  // Mobile renders either launch outcome — a structured chat or a terminal agent — so it may ask
  // the host to pick. Without this the host refuses `agent.launch` and every mobile create with an
  // agent stays a PTY.
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  // Reads a listed launch tab with no terminal yet as not started, so the host may show it early.
  AGENT_LAUNCH_UNSTARTED_TAB_CLIENT_CAPABILITY,
  // Reads `agent_launch_tab_closed` (a user closed its tab, which stopped it) as a definite answer.
  AGENT_LAUNCH_TAB_CLOSED_CLIENT_CAPABILITY,
  // Native chat offers no Stop for a turn the host restored but could not confirm.
  AGENT_STATUS_RESTORED_UNCONFIRMED_RUNTIME_CAPABILITY,
  // A new empty chat waits at rest and its first message starts the agent, as on desktop.
  AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY,
  // The session screen docks a card for the asks agents raise in this host's terminals.
  ASK_SURFACE_CLIENT_CAPABILITY,
  // It also docks a chat's pane-less ask in its workspace, so the host may register one with no desktop open.
  ASK_WORKTREE_SURFACE_CLIENT_CAPABILITY,
  // The avatar's verified hold card shows the exact request, so the host accepts this phone's Approve.
  AVATAR_VERIFIED_HOLD_CAPABILITY,
  AVATAR_REVIEWED_CHANGE_CAPABILITY,
  // Reads a plugin agent's icon and why it can't start.
  PLUGIN_AGENTS_CLIENT_CAPABILITY,
  // Takes the values an agent publishes beside its chat.
  AGENT_SESSION_AGENT_DATA_CLIENT_CAPABILITY,
  // Draws a decision card's buttons and fields, so it reads the card itself.
  AGENT_SESSION_VIEW_CONTROLS_CLIENT_CAPABILITY,
  // Browses a chat's candidate checkpoints and restores them on the owning host.
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY
])

export const MOBILE_RUNTIME_CLIENT_CAPABILITY_UPDATE_METHOD =
  'runtime.clientCapabilities.update' as const

export function mobileRuntimeClientCapabilityUpdateParams(clientHostedRows = false): {
  clientCapabilities: string[]
} {
  return {
    clientCapabilities: clientHostedRows
      ? [...MOBILE_RUNTIME_CLIENT_CAPABILITIES, BROWSER_CLIENT_HOST_ROWS_CLIENT_CAPABILITY]
      : [...MOBILE_RUNTIME_CLIENT_CAPABILITIES]
  }
}

export function mobileRuntimeClientCapabilityUpdateRequest(args: {
  id: string
  deviceToken: string
}): {
  id: string
  deviceToken: string
  method: typeof MOBILE_RUNTIME_CLIENT_CAPABILITY_UPDATE_METHOD
  params: { clientCapabilities: string[] }
} {
  return {
    id: args.id,
    deviceToken: args.deviceToken,
    method: MOBILE_RUNTIME_CLIENT_CAPABILITY_UPDATE_METHOD,
    params: mobileRuntimeClientCapabilityUpdateParams()
  }
}

export function advertiseMobileRuntimeClientCapabilities(
  send: (request: unknown) => boolean | void,
  id: string,
  deviceToken: string
): void {
  send(mobileRuntimeClientCapabilityUpdateRequest({ id, deviceToken }))
}
