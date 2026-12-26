import {
  AVATAR_REVIEWED_CHANGE_CAPABILITY,
  AVATAR_VERIFIED_HOLD_CAPABILITY
} from './avatar/avatar-capability'
import { AGENT_SESSION_AGENT_DATA_CLIENT_CAPABILITY } from './agent-session-agent-data'
import { AGENT_SESSION_VIEW_CONTROLS_CLIENT_CAPABILITY } from './agent-session-view-reply-capabilities'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from './agent-session-current-requests-capability'
import { PLUGIN_CATALOG_V2_CAPABILITY } from './host-runtime-capabilities'
import { TERMINAL_IMAGE_VIEWER_CAPABILITY } from './terminal-image-viewer-capability'
import { BROWSER_CLIENT_HOST_REQUEST_CAPABILITY } from './browser-client-host-request-protocol'
import {
  AGENT_SESSION_ACCEPTED_SEND_RUNTIME_CAPABILITY,
  AGENT_SESSION_PENDING_SEND_RESULT_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_IMAGE_CARDS_CLIENT_CAPABILITY,
  AGENT_SESSION_SNAPSHOT_CATCH_UP_CLIENT_CAPABILITY,
  AGENT_STATUS_RESTORED_UNCONFIRMED_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_PAGE_METADATA_RUNTIME_CAPABILITY,
  BROWSER_VIEWER_FILES_CLIENT_CAPABILITY,
  CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY,
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  NATIVE_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  SESSION_TABS_RETIREMENT_PROOF_DELTA_RUNTIME_CAPABILITY,
  SESSION_TABS_TAB_DELTA_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  WORKTREE_BACKGROUND_REMOVAL_RUNTIME_CAPABILITY
} from './protocol-version'
import { AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY } from './agent-session-create-capabilities'
import {
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY
} from './agent-session-runtime-capabilities'
import { AGENT_SESSION_OPTIONAL_MODEL_CLIENT_CAPABILITY } from './agent-session-optional-model-capability'
import { AGENT_SESSION_REVIEW_CARDS_CAPABILITY } from './native-chat-review'
import {
  CURSOR_HERMES_CHAT_CAPABILITY,
  KIMI_COPILOT_CHAT_CAPABILITY,
  MERCURY_SUPERVISOR_CHAT_CAPABILITY,
  PLUGIN_AGENTS_CLIENT_CAPABILITY
} from './structured-agent-session-surface-capabilities'

// Electron clients can decode client-hosted page placement; becoming a page
// host still requires the separate authenticated browser-client lease.
export const ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES = [
  ...NATIVE_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
  TERMINAL_IMAGE_VIEWER_CAPABILITY,
  AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY,
  AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
  AGENT_SESSION_PENDING_SEND_RESULT_RUNTIME_CAPABILITY,
  AGENT_SESSION_ACCEPTED_SEND_RUNTIME_CAPABILITY,
  AGENT_SESSION_SNAPSHOT_CATCH_UP_CLIENT_CAPABILITY,
  // The renderer that reads a paired host's structured chats is the one that reads its own.
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  AGENT_SESSION_REVIEW_CARDS_CAPABILITY,
  AGENT_SESSION_OPTIONAL_MODEL_CLIENT_CAPABILITY,
  // Same renderer: its queued cards show their images, and Edit keeps them.
  AGENT_SESSION_QUEUED_IMAGE_CARDS_CLIENT_CAPABILITY,
  // Same renderer: it reads each host's `agentSession.agents` and renders any agent listed there.
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  KIMI_COPILOT_CHAT_CAPABILITY,
  CURSOR_HERMES_CHAT_CAPABILITY,
  MERCURY_SUPERVISOR_CHAT_CAPABILITY,
  // The desktop picks each launch's mode from its own settings before asking the host.
  STRUCTURED_AGENT_SESSION_CLIENT_LAUNCH_MODE_CAPABILITY,
  // The renderer shows a chat row as Chat with its engine as detail.
  CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY,
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_PAGE_METADATA_RUNTIME_CAPABILITY,
  BROWSER_VIEWER_FILES_CLIENT_CAPABILITY,
  // The renderer starts hosting when a server's page needs a desktop and none holds a lease.
  BROWSER_CLIENT_HOST_REQUEST_CAPABILITY,
  // Why: only the renderer runs the retirement-proof ledger; CLI and mobile must keep full lists.
  SESSION_TABS_RETIREMENT_PROOF_DELTA_RUNTIME_CAPABILITY,
  // Main restores every tab-delta frame before the window or any other reader sees it.
  SESSION_TABS_TAB_DELTA_RUNTIME_CAPABILITY,
  // Only the renderer shows Deleting for a `removing` row; CLI and mobile get those rows omitted.
  WORKTREE_BACKGROUND_REMOVAL_RUNTIME_CAPABILITY,
  // The renderer shows a restored, unconfirmed agent row as identity only.
  AGENT_STATUS_RESTORED_UNCONFIRMED_RUNTIME_CAPABILITY,
  // The renderer shows a verified avatar hold's own lines before you approve it.
  AVATAR_VERIFIED_HOLD_CAPABILITY,
  AVATAR_REVIEWED_CHANGE_CAPABILITY,
  // The renderer draws a plugin agent's icon and says why it can't start.
  PLUGIN_AGENTS_CLIENT_CAPABILITY,
  // The renderer opens API 2 panels and searches the plugins that answer the palette.
  PLUGIN_CATALOG_V2_CAPABILITY,
  // The renderer reads the values an agent publishes beside its chat.
  AGENT_SESSION_AGENT_DATA_CLIENT_CAPABILITY,
  // The renderer draws a decision card's buttons and fields, so it reads the card itself.
  AGENT_SESSION_VIEW_CONTROLS_CLIENT_CAPABILITY,
  // The renderer browses a chat's candidate checkpoints and restores them on the owning host.
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_RUNTIME_CAPABILITY
] as const
