import { PLUGIN_COMMAND_SPECS } from './plugin'
import { specPaths, type CommandSpec } from '../args'
import { ASK_COMMAND_SPECS } from '../fork-ask-question-tool/specs'
import { CONSULT_COMMAND_SPECS } from '../consult/specs'
import { HEIMDALL_COMMAND_SPECS } from '../fork-heimdall/specs'
import { LOOP_AGENT_COMMAND_SPECS, LOOP_RACE_COMMAND_SPECS } from '../fork-loops/agent-race-specs'
import { LOOP_CHECKPOINT_COMMAND_SPECS } from '../fork-loops/checkpoint-specs'
import { LOOP_COMMAND_SPECS } from '../fork-loops/specs'
import { ACCOUNT_COMMAND_SPECS } from './account'
import { BROWSER_ADVANCED_COMMAND_SPECS } from './browser-advanced'
import { BROWSER_BASIC_COMMAND_SPECS } from './browser-basic'
import { AUTOMATION_COMMAND_SPECS } from './automations'
import { CORE_COMMAND_SPECS } from './core'
import { FILE_COMMAND_SPECS } from './file'
import { PROJECT_COMMAND_SPECS } from './project'
import { ORCHESTRATION_COMMAND_SPECS } from './orchestration'
import { COMPUTER_COMMAND_SPECS } from './computer'
import { ENVIRONMENT_COMMAND_SPECS } from './environment'
import { MANAGED_SERVER_COMMAND_SPECS } from './managed-server'
import { AGENT_HOOK_COMMAND_SPECS } from './agent-hooks'
import { AGENT_LAUNCH_COMMAND_SPECS } from './agent-launch'
import { AGENT_SEND_WAIT_COMMAND_SPECS } from './agent-send-wait'
import { DIAGNOSTICS_COMMAND_SPECS } from './diagnostics'
import { SPEECH_COMMAND_SPECS } from './speech'
import { TERMINAL_DAEMON_COMMAND_SPECS } from './terminal-daemon'
import { TRAJECTORY_STORE_COMMAND_SPECS } from './trajectory-store'
import { EMULATOR_COMMAND_SPECS } from './emulator'
import { INTROSPECTION_COMMAND_SPECS } from './introspection'
import { JIRA_COMMAND_SPECS } from './jira'
import { LINEAR_COMMAND_SPECS } from './linear'
import { VM_COMMAND_SPECS } from './vm'
import { SKILL_COMMAND_SPECS } from './skills'
import { LEDGER_COMMAND_SPECS } from './ledger'
import { PORTS_COMMAND_SPECS } from './ports'
import { AGENT_SESSION_COMMAND_SPECS } from './agent-sessions'
import { SEARCH_COMMAND_SPECS } from './search'
import { PROFILE_STATE_COMMAND_SPECS } from './profile-state'
import { REFERENCE_COMMAND_SPECS } from './reference'
import { OBSERVE_COMMAND_SPECS } from './observe'
import { SAVED_VIEW_COMMAND_SPECS } from './saved-view'
import { TAG_COMMAND_SPECS } from './tag'
import { MCP_COMMAND_SPECS } from './mcp'
import { WORKSPACE_CLEANUP_COMMAND_SPECS } from './workspace-cleanup'
import { REVIEW_COMMAND_SPECS } from './review'
import { AVATAR_COMMAND_SPECS } from './avatar'
import { PAIR_COMMAND_SPECS } from './pair'
import { NEEDS_YOU_COMMAND_SPECS } from './needs-you'
import { ADMIN_COMMAND_SPECS } from './admin'
import { CHAT_COMMAND_SPECS } from './chat'
import { EVENTS_COMMAND_SPECS } from './events'
import { PUBLIC_CLI_COMMAND_SPECS } from './public-cli'
import { buildGeneratedCommands } from '../public-cli/generated-commands'
import { PUBLIC_METHOD_SPECS } from '../../shared/public-rpc/public-methods'
import { VIEW_COMMAND_SPECS } from './view'
import { DEV_COMMAND_SPECS } from './dev'

const HAND_WRITTEN_COMMAND_SPECS: CommandSpec[] = [
  ...CORE_COMMAND_SPECS,
  ...DEV_COMMAND_SPECS,
  ...PLUGIN_COMMAND_SPECS,
  ...REFERENCE_COMMAND_SPECS,
  ...OBSERVE_COMMAND_SPECS,
  ...TAG_COMMAND_SPECS,
  ...SAVED_VIEW_COMMAND_SPECS,
  ...MCP_COMMAND_SPECS,
  ...WORKSPACE_CLEANUP_COMMAND_SPECS,
  ...REVIEW_COMMAND_SPECS,
  ...AVATAR_COMMAND_SPECS,
  ...PAIR_COMMAND_SPECS,
  ...NEEDS_YOU_COMMAND_SPECS,
  ...ASK_COMMAND_SPECS,
  ...CONSULT_COMMAND_SPECS,
  ...HEIMDALL_COMMAND_SPECS,
  ...LOOP_COMMAND_SPECS,
  ...LOOP_CHECKPOINT_COMMAND_SPECS,
  ...LOOP_AGENT_COMMAND_SPECS,
  ...LOOP_RACE_COMMAND_SPECS,
  ...ACCOUNT_COMMAND_SPECS,

  ...PROJECT_COMMAND_SPECS,
  ...FILE_COMMAND_SPECS,
  ...AUTOMATION_COMMAND_SPECS,
  ...BROWSER_BASIC_COMMAND_SPECS,
  ...BROWSER_ADVANCED_COMMAND_SPECS,
  ...ORCHESTRATION_COMMAND_SPECS,
  ...COMPUTER_COMMAND_SPECS,
  ...AGENT_HOOK_COMMAND_SPECS,
  ...AGENT_LAUNCH_COMMAND_SPECS,
  ...AGENT_SESSION_COMMAND_SPECS,
  ...AGENT_SEND_WAIT_COMMAND_SPECS,
  ...DIAGNOSTICS_COMMAND_SPECS,
  ...SPEECH_COMMAND_SPECS,
  ...TERMINAL_DAEMON_COMMAND_SPECS,
  ...TRAJECTORY_STORE_COMMAND_SPECS,
  ...INTROSPECTION_COMMAND_SPECS,
  ...ENVIRONMENT_COMMAND_SPECS,
  ...MANAGED_SERVER_COMMAND_SPECS,
  ...JIRA_COMMAND_SPECS,
  ...LINEAR_COMMAND_SPECS,
  ...VM_COMMAND_SPECS,
  ...EMULATOR_COMMAND_SPECS,
  ...SKILL_COMMAND_SPECS,
  ...LEDGER_COMMAND_SPECS,
  ...SEARCH_COMMAND_SPECS,
  ...PORTS_COMMAND_SPECS,
  ...PROFILE_STATE_COMMAND_SPECS,
  ...VIEW_COMMAND_SPECS,
  ...PUBLIC_CLI_COMMAND_SPECS,
  ...EVENTS_COMMAND_SPECS,
  ...CHAT_COMMAND_SPECS,
  ...ADMIN_COMMAND_SPECS
]

const HAND_WRITTEN_PATHS: ReadonlySet<string> = new Set(
  HAND_WRITTEN_COMMAND_SPECS.flatMap((spec) => specPaths(spec).map((path) => path.join(' ')))
)

/** Commands derived from public method specs; a hand-written command with the same path wins. */
export const GENERATED_COMMANDS = buildGeneratedCommands(PUBLIC_METHOD_SPECS, HAND_WRITTEN_PATHS)

export const COMMAND_SPECS: CommandSpec[] = [
  ...HAND_WRITTEN_COMMAND_SPECS,
  ...GENERATED_COMMANDS.specs
]
