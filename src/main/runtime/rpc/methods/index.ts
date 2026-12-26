import { STATUS_METHODS } from './status'
import { DESKTOP_WINDOW_METHODS } from './desktop-window'
import { SIDEBAR_INPUT_METHODS } from './sidebar-inputs'
import { QUIRKYD_TERMINAL_CENSUS_METHODS } from './quirkyd-terminal-census'
import { AI_VAULT_METHODS } from './ai-vault'
import { AUTOMATION_METHODS } from './automations'
import { REPO_METHODS } from './repo'
import { WORKTREE_METHODS } from './worktree'
import { WORKTREE_TAG_METHODS } from './worktree-tag'
import { WORKSPACE_VIEW_METHODS } from './workspace-view'
import { REFERENCE_METHODS } from './reference'
import { TERMINAL_METHODS } from './terminal'
import { TERMINAL_ORPHAN_METHODS } from './terminal-orphan'
import { BROWSER_CORE_METHODS } from './browser-core'
import { BROWSER_IDENTITY_METHODS } from './browser-identity-rpc'
import { BROWSER_EXTRA_METHODS } from './browser-extras'
import { BROWSER_SCREENCAST_METHODS } from './browser-screencast'
import { BROWSER_VIEWER_DOWNLOAD_METHODS } from './browser-viewer-downloads'
import { BROWSER_VIEWER_PRINT_METHODS } from './browser-viewer-print'
import { BROWSER_VIEWER_FILE_METHODS } from './browser-viewer-files'
import { BROWSER_GRAB_METHODS } from './browser-grab'
import { BROWSER_CLIENT_HOST_METHODS } from './browser-client-host'
import { DESKTOP_BROWSER_BRIDGE_RPC_METHODS } from './desktop-browser-bridge'
import { BROWSER_CLIENT_FILE_CHANNEL_METHODS } from './browser-client-file-channel'
import { BROWSER_NETWORK_TUNNEL_METHODS } from './browser-network-tunnel'
import { NETWORK_PORT_FORWARD_METHODS } from './network-port-forward'
import { ORCHESTRATION_METHODS } from './orchestration'
import { NOTIFICATION_METHODS } from './notifications'
import { STATS_METHODS } from './stats'
import { DIAGNOSTICS_METHODS } from './diagnostics'
import { TERMINAL_DAEMON_METHODS } from './terminal-daemon'
import { TRAJECTORY_STORE_METHODS } from './trajectory-store'
import { ACCOUNT_METHODS } from './accounts'
import { ANTIGRAVITY_ACCOUNT_METHODS } from './antigravity-accounts'
import { USAGE_CREDENTIAL_METHODS } from './usage-credentials'
import { PREFLIGHT_METHODS } from './preflight'
import { COMPUTER_METHODS } from './computer'
import { SESSION_TAB_METHODS } from './session-tabs'
import { NATIVE_CHAT_METHODS } from './native-chat'
import { FILE_METHODS } from './files'
import { GIT_METHODS } from './git'
import { GIT_SCM_METHODS } from './git-scm-methods'
import { GITHUB_METHODS } from './github'
import { GITLAB_METHODS } from './gitlab'
import { HOSTED_REVIEW_METHODS } from './hosted-review'
import { HOSTED_REVIEW_VERB_METHODS } from './hosted-review-verbs'
import { REVIEW_BEHAVIOR_METHODS } from './review-behavior'
import { LINEAR_METHODS } from './linear'
import { LINEAR_AGENT_ACCESS_METHODS } from './linear-agent-access'
import { JIRA_METHODS } from './jira'
import { SSH_METHODS } from './ssh'
import { MANAGED_SERVER_METHODS } from './managed-server'
import { SPEECH_METHODS } from './speech/speech'
import { CLIENT_FOCUS_METHODS } from './client-focus'
import { CLIENT_UI_METHODS } from './client-ui'
import { CLIENT_EVENT_METHODS } from './client-events'
import { UNSAVED_TEXT_METHODS } from '../../../native-chat/turn-review/unsaved-text/unsaved-text-rpc-methods'
import { WORKSPACE_PORT_METHODS } from './workspace-ports'
import { WORKSPACE_CLEANUP_METHODS } from './workspace-cleanup'
import { PLUGIN_METHODS } from './plugins'
import { SKILL_METHODS } from './skills'
import { MCP_SERVER_METHODS } from './mcp-servers'
import { CLIPBOARD_METHODS } from './clipboard'
import { HOST_CAPABILITY_METHODS } from './host-capabilities'
import { MOBILE_WEB_BUNDLE_METHODS } from './mobile-web-bundle'
import { RUNTIME_CLIENT_CAPABILITY_METHODS } from './runtime-client-capabilities'
import { EMULATOR_METHODS } from './emulator'
import { PAIRING_METHODS } from './pairing'
import { MOBILE_PROJECT_SECTIONS_METHODS } from './mobile-project-sections'
import { UPDATER_METHODS } from './updater'
import { AUTOMATIC_WORK_METHODS } from './automatic-work'
import { AGENT_SESSION_METHODS } from './agent-session'
import { STRUCTURED_AGENT_SESSION_METHODS } from './structured-agent-session'
import { AGENT_MENTION_METHODS } from './agent-mention'
import { STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS } from './structured-agent-session-attachments'
import { STRUCTURED_AGENT_SESSION_VISUAL_METHODS } from './structured-agent-session-visual'
import { STRUCTURED_AGENT_SESSION_READ_SKILL_FILE_METHODS } from './structured-agent-session-read-skill-file'
import { STRUCTURED_AGENT_SESSION_AGENTS_METHODS } from './structured-agent-session-agents'
import { STRUCTURED_AGENT_SESSION_SUBAGENT_TRANSCRIPT_METHODS } from './structured-agent-session-subagent-transcript'
import { MANAGED_RUNTIME_INSTALL_METHODS } from './managed-runtime-install'
import { AGENT_CLI_UPDATE_METHODS } from './agent-cli-update'
import { LEDGER_METHODS } from './ledger'
import { TRACE_OBSERVATION_METHODS } from './trace-observation'
import { AGENT_LAUNCH_METHODS } from './agent-launch'
import { AGENT_SEND_WAIT_METHODS } from './agent-send-wait'
import { ASK_METHODS } from './fork-ask-question-tool/ask'
import { HEIMDALL_METHODS } from './fork-heimdall/heimdall'
import { ADAPTIVE_LOOPS_METHODS } from './fork-loops/adaptive-loops'
import { LOOPS_METHODS } from './fork-loops/loops'
import { LOOP_AGENT_METHODS } from './fork-loops/loop-agents'
import { LOOP_CHECKPOINT_METHODS } from './fork-loops/loop-checkpoints'
import { LOOP_RACE_METHODS } from './fork-loops/loop-races'
import { AVATAR_METHODS } from './avatar'
import { AVATAR_AGENT_METHODS } from './avatar-agent'
import { AVATAR_INBOX_METHODS } from './avatar-inbox'
import { BOT_METHODS } from './bots'
import { BOT_SOUL_METHODS } from './bots-soul'
import { MERCURY_MIGRATION_METHODS } from './mercury-migration'
import { BOT_DELIVERY_METHODS } from './bots-deliveries'
import { BOT_ASSIGNMENT_METHODS } from './bots-assignments'
import { AGENT_WORKER_METHODS } from './agent-worker-control'
import { MERCURY_CHANGE_METHODS } from './mercury-changes'
import { MERCURY_PROFILE_METHODS } from './mercury-profiles'
import { MERCURY_SPEND_METHODS } from './mercury-spend'
import { MERCURY_LEARNING_METHODS } from './mercury-learning'
import { NEEDS_YOU_METHODS } from './needs-you'
import { PUBLIC_EVENT_METHODS } from './public-events'
import { UI_ACTION_METHODS } from './ui-actions'
import {
  LAYOUT_APPLY_METHODS,
  LAYOUT_VIEW_REPORT_METHODS,
  WORKSPACE_LAYOUT_METHODS
} from './workspace-layout'
import { QUIRKY_SIDEBAR_INPUTS_IS_MAIN } from '../../../../shared/sidebar-inputs-switch'
import type { RpcAnyMethodDeclaration } from '../core'

// Keep groups separate during inference; runtime consumers need only the declaration shape.
// Why two lists: one overruns the type length the compiler can emit.
const SESSION_AND_AGENT_METHOD_GROUPS = [
  STATUS_METHODS,
  DESKTOP_WINDOW_METHODS,
  QUIRKYD_TERMINAL_CENSUS_METHODS,
  AI_VAULT_METHODS,
  LEDGER_METHODS,
  TRACE_OBSERVATION_METHODS,
  ASK_METHODS,
  HEIMDALL_METHODS,
  LOOPS_METHODS,
  ADAPTIVE_LOOPS_METHODS,
  LOOP_CHECKPOINT_METHODS,
  LOOP_AGENT_METHODS,
  LOOP_RACE_METHODS,
  AVATAR_METHODS,
  AVATAR_INBOX_METHODS,
  AVATAR_AGENT_METHODS,
  BOT_METHODS,
  BOT_SOUL_METHODS,
  BOT_DELIVERY_METHODS,
  BOT_ASSIGNMENT_METHODS,
  AGENT_WORKER_METHODS,
  MERCURY_PROFILE_METHODS,
  MERCURY_MIGRATION_METHODS,
  MERCURY_SPEND_METHODS,
  MERCURY_CHANGE_METHODS,
  MERCURY_LEARNING_METHODS,
  NEEDS_YOU_METHODS,
  AUTOMATION_METHODS,
  REPO_METHODS,
  WORKTREE_METHODS,
  WORKTREE_TAG_METHODS,
  WORKSPACE_VIEW_METHODS,
  REFERENCE_METHODS,
  AGENT_SESSION_METHODS,
  STRUCTURED_AGENT_SESSION_METHODS,
  AGENT_MENTION_METHODS,
  STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS,
  STRUCTURED_AGENT_SESSION_VISUAL_METHODS,
  STRUCTURED_AGENT_SESSION_READ_SKILL_FILE_METHODS,
  STRUCTURED_AGENT_SESSION_AGENTS_METHODS,
  STRUCTURED_AGENT_SESSION_SUBAGENT_TRANSCRIPT_METHODS,
  MANAGED_RUNTIME_INSTALL_METHODS,
  AGENT_CLI_UPDATE_METHODS,
  AGENT_LAUNCH_METHODS,
  AGENT_SEND_WAIT_METHODS,
  TERMINAL_METHODS,
  TERMINAL_ORPHAN_METHODS,
  BROWSER_CORE_METHODS,
  BROWSER_IDENTITY_METHODS,
  BROWSER_SCREENCAST_METHODS,
  BROWSER_VIEWER_DOWNLOAD_METHODS,
  BROWSER_VIEWER_PRINT_METHODS,
  BROWSER_VIEWER_FILE_METHODS,
  BROWSER_GRAB_METHODS,
  BROWSER_EXTRA_METHODS,
  BROWSER_CLIENT_HOST_METHODS,
  DESKTOP_BROWSER_BRIDGE_RPC_METHODS,
  BROWSER_CLIENT_FILE_CHANNEL_METHODS,
  BROWSER_NETWORK_TUNNEL_METHODS,
  ORCHESTRATION_METHODS,
  NOTIFICATION_METHODS,
  STATS_METHODS,
  DIAGNOSTICS_METHODS,
  TERMINAL_DAEMON_METHODS,
  TRAJECTORY_STORE_METHODS,
  ACCOUNT_METHODS,
  ANTIGRAVITY_ACCOUNT_METHODS,
  USAGE_CREDENTIAL_METHODS,
  PREFLIGHT_METHODS,
  COMPUTER_METHODS,
  SESSION_TAB_METHODS,
  WORKSPACE_LAYOUT_METHODS,
  LAYOUT_APPLY_METHODS,
  LAYOUT_VIEW_REPORT_METHODS,
  NATIVE_CHAT_METHODS
] as const

const WORKSPACE_AND_CLIENT_METHOD_GROUPS = [
  FILE_METHODS,
  GIT_METHODS,
  GIT_SCM_METHODS,
  REVIEW_BEHAVIOR_METHODS,
  GITHUB_METHODS,
  GITLAB_METHODS,
  HOSTED_REVIEW_METHODS,
  HOSTED_REVIEW_VERB_METHODS,
  LINEAR_METHODS,
  LINEAR_AGENT_ACCESS_METHODS,
  JIRA_METHODS,
  SSH_METHODS,
  MANAGED_SERVER_METHODS,
  SPEECH_METHODS,
  WORKSPACE_PORT_METHODS,
  WORKSPACE_CLEANUP_METHODS,
  PLUGIN_METHODS,
  SKILL_METHODS,
  MCP_SERVER_METHODS,
  CLIPBOARD_METHODS,
  HOST_CAPABILITY_METHODS,
  MOBILE_WEB_BUNDLE_METHODS,
  RUNTIME_CLIENT_CAPABILITY_METHODS,
  CLIENT_EVENT_METHODS,
  UNSAVED_TEXT_METHODS,
  CLIENT_FOCUS_METHODS,
  CLIENT_UI_METHODS,
  UI_ACTION_METHODS,
  PUBLIC_EVENT_METHODS,
  EMULATOR_METHODS,
  PAIRING_METHODS,
  MOBILE_PROJECT_SECTIONS_METHODS,
  // Switch point: a window-fed build publishes no sidebar input.
  ...(QUIRKY_SIDEBAR_INPUTS_IS_MAIN ? [SIDEBAR_INPUT_METHODS] : []),
  UPDATER_METHODS,
  AUTOMATIC_WORK_METHODS,
  NETWORK_PORT_FORWARD_METHODS
] as const

export type RegisteredRpcMethod =
  | (typeof SESSION_AND_AGENT_METHOD_GROUPS)[number][number]
  | (typeof WORKSPACE_AND_CLIENT_METHOD_GROUPS)[number][number]

const SESSION_AND_AGENT_METHODS: readonly RpcAnyMethodDeclaration[] =
  SESSION_AND_AGENT_METHOD_GROUPS.flat()
const WORKSPACE_AND_CLIENT_METHODS: readonly RpcAnyMethodDeclaration[] =
  WORKSPACE_AND_CLIENT_METHOD_GROUPS.flat()

export const ALL_RPC_METHODS: readonly RpcAnyMethodDeclaration[] = [
  ...SESSION_AND_AGENT_METHODS,
  ...WORKSPACE_AND_CLIENT_METHODS
]
