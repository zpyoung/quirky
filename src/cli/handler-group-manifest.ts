import { PLUGIN_COMMAND_SPECS } from './specs/plugin'
import type { CommandHandler } from './dispatch'
import { BROWSER_HANDLER_GROUPS } from './browser-handler-groups'
import { JIRA_HANDLER_GROUP } from './jira-handler-group'
import { LINEAR_HANDLER_GROUP } from './linear-handler-group'
import { REFERENCE_HANDLER_GROUP } from './reference-handler-group'
import { TAG_HANDLER_GROUP } from './tag-handler-group'
import { MCP_HANDLER_GROUP } from './mcp-handler-group'
import { WORKSPACE_CLEANUP_HANDLER_GROUP } from './workspace-cleanup-handler-group'
import { REVIEW_HANDLER_GROUP } from './review-handler-group'
import { AVATAR_HANDLER_GROUP } from './avatar-handler-group'
import { PAIR_HANDLER_GROUP } from './pair-handler-group'
import { ADMIN_HANDLER_GROUPS } from './handlers/admin-group'
import { CHAT_HANDLER_GROUPS } from './handlers/chat-group'
import { GENERATED_COMMANDS } from './specs'

export type HandlerGroup = {
  name: string
  // Why: eager string keys let dispatch build (and duplicate-check) the whole
  // command table without loading any group's transitive module graph.
  keys: readonly string[]
  load: () => Promise<Record<string, CommandHandler>>
}

// Why: `keys` mirrors each group's exported record and is verified against the
// real exports by handler-group-manifest.test.ts, so drift fails CI, not dispatch.
export const HANDLER_GROUPS: readonly HandlerGroup[] = [
  {
    name: 'plugin',
    keys: PLUGIN_COMMAND_SPECS.map((spec) => spec.path.join(' ')),
    load: async () => (await import('./handlers/plugin.js')).PLUGIN_HANDLERS
  },
  JIRA_HANDLER_GROUP,
  LINEAR_HANDLER_GROUP,
  REFERENCE_HANDLER_GROUP,
  TAG_HANDLER_GROUP,
  MCP_HANDLER_GROUP,
  WORKSPACE_CLEANUP_HANDLER_GROUP,
  REVIEW_HANDLER_GROUP,
  AVATAR_HANDLER_GROUP,
  PAIR_HANDLER_GROUP,
  {
    name: 'core',
    keys: ['claude-teams', 'open', 'serve', 'status'],
    load: async () => (await import('./handlers/core.js')).CORE_HANDLERS
  },
  {
    name: 'view',
    keys: ['view open', 'view update', 'view patch', 'view get', 'view close'],
    load: async () => (await import('./handlers/view.js')).VIEW_HANDLERS
  },
  {
    name: 'brainstorm',
    keys: [
      'brainstorm step',
      'brainstorm status',
      'brainstorm decide',
      'brainstorm reply',
      'brainstorm mock',
      'brainstorm spec'
    ],
    load: async () => (await import('./handlers/brainstorm.js')).BRAINSTORM_HANDLERS
  },
  {
    name: 'consult',
    keys: ['consult', 'consult wait', 'consult open-point'],
    load: async () => (await import('./consult/handlers.js')).CONSULT_HANDLERS
  },
  {
    name: 'serve-reset-identity',
    keys: ['serve reset-identity'],
    load: async () =>
      (await import('./handlers/serve-reset-identity.js')).SERVE_RESET_IDENTITY_HANDLERS
  },
  {
    name: 'serve-restore',
    keys: ['serve restore resume'],
    load: async () => (await import('./handlers/serve-restore.js')).SERVE_RESTORE_HANDLERS
  },
  {
    name: 'serve-service',
    keys: ['serve service install', 'serve service status', 'serve service uninstall'],
    load: async () => (await import('./handlers/serve-service.js')).SERVE_SERVICE_HANDLERS
  },
  {
    name: 'account',
    keys: ['account add', 'account list', 'account select', 'account rm'],
    load: async () => (await import('./handlers/account.js')).ACCOUNT_HANDLERS
  },
  {
    name: 'ask',
    keys: ['ask', 'ask wait', 'ask cancel'],
    load: async () => (await import('./fork-ask-question-tool/handlers.js')).ASK_HANDLERS
  },
  {
    name: 'heimdall',
    keys: [
      'heimdall debug',
      'heimdall list',
      'heimdall show',
      'heimdall objective',
      'heimdall create objective',
      'heimdall create hosted-review',
      'heimdall pause',
      'heimdall resume',
      'heimdall disarm',
      'heimdall rm',
      'heimdall approve',
      'heimdall answer',
      'heimdall answer-escalation',
      'heimdall stop-worker',
      'heimdall budget',
      'heimdall set-concurrency'
    ],
    load: async () => (await import('./fork-heimdall/handlers.js')).HEIMDALL_HANDLERS
  },
  {
    name: 'loop',
    keys: [
      'loop create',
      'loop list',
      'loop show',
      'loop pause',
      'loop resume',
      'loop stop',
      'loop steer',
      'loop edit'
    ],
    load: async () => (await import('./fork-loops/handlers.js')).LOOP_HANDLERS
  },
  {
    name: 'workstream',
    keys: [
      'workstream show',
      'workstream todo add',
      'workstream todo update',
      'workstream todo done',
      'workstream todo reorder',
      'workstream log',
      'workstream escalate',
      'workstream milestone',
      'workstream attach-file',
      'workstream decision request',
      'workstream decision settle',
      'workstream decision pass',
      'workstream decision list',
      'workstream report',
      'workstream directive',
      'workstream summary set',
      'workstream rule add',
      'workstream rule rm',
      'workstream list',
      'workstream stage show',
      'workstream stage launch',
      'workstream stage advance',
      'workstream stage skip',
      'workstream stage verdict',
      'workstream stage handoff'
    ],
    load: async () => (await import('./fork-workstreams/handlers.js')).WORKSTREAM_HANDLERS
  },
  {
    name: 'pipeline',
    keys: ['pipeline run', 'pipeline stop', 'pipeline runs', 'pipeline wait'],
    load: async () => (await import('./fork-workstreams/pipeline-handlers.js')).PIPELINE_HANDLERS
  },
  {
    name: 'issue',
    keys: [
      'issue list',
      'issue show',
      'issue create',
      'issue update',
      'issue comment',
      'issue relate',
      'issue next',
      'issue triage',
      'issue decision list',
      'issue decision show',
      'issue decision create',
      'issue decision update'
    ],
    load: async () => (await import('./handlers/issue.js')).ISSUE_HANDLERS
  },
  {
    name: 'issue-workflow',
    keys: [
      'issue workflow list',
      'issue workflow show',
      'issue workflow create',
      'issue workflow edit',
      'issue workflow enable',
      'issue workflow disable',
      'issue workflow archive',
      'issue workflow restore',
      'issue workflow order',
      'issue workflow test',
      'issue workflow run',
      'issue workflow runs',
      'issue workflow approve',
      'issue workflow dismiss',
      'issue workflow retry',
      'issue workflow cancel'
    ],
    load: async () => (await import('./handlers/issue-workflow.js')).ISSUE_WORKFLOW_HANDLERS
  },
  {
    name: 'ledger',
    keys: [
      'ledger file',
      'ledger list',
      'ledger show',
      'ledger edit',
      'ledger state',
      'ledger review',
      'ledger revert',
      'ledger import'
    ],
    load: async () => (await import('./handlers/ledger.js')).LEDGER_HANDLERS
  },
  {
    name: 'automations',
    keys: [
      'automations list',
      'automations show',
      'automations create',
      'automations edit',
      'automations remove',
      'automations run',
      'automations runs'
    ],
    load: async () => (await import('./handlers/automations.js')).AUTOMATION_HANDLERS
  },
  {
    name: 'project',
    keys: [
      'project list',
      'project setups',
      'project setup-existing-folder',
      'project setup-clone',
      'project setup-create',
      'project setup-update',
      'project setup-delete'
    ],
    load: async () => (await import('./handlers/project.js')).PROJECT_HANDLERS
  },
  {
    name: 'repo',
    keys: [
      'repo list',
      'repo add',
      'repo show',
      'repo set',
      'repo set-base-ref',
      'repo search-refs'
    ],
    load: async () => (await import('./handlers/repo.js')).REPO_HANDLERS
  },
  {
    name: 'worktree',
    keys: [
      'worktree ps',
      'worktree list',
      'worktree show',
      'worktree current',
      'worktree create',
      'worktree set',
      'worktree rm'
    ],
    load: async () => (await import('./handlers/worktree.js')).WORKTREE_HANDLERS
  },
  {
    name: 'file',
    keys: ['file open', 'file diff', 'file open-changed'],
    load: async () => (await import('./handlers/file.js')).FILE_HANDLERS
  },
  {
    name: 'terminal',
    keys: [
      'terminal list',
      'terminal show',
      'terminal read',
      'terminal send',
      'terminal wait',
      'terminal stop',
      'terminal rename',
      'terminal set-pane-title',
      'terminal create',
      'terminal switch',
      'terminal close',
      'terminal split'
    ],
    load: async () => (await import('./handlers/terminal.js')).TERMINAL_HANDLERS
  },
  ...BROWSER_HANDLER_GROUPS,
  {
    name: 'orchestration',
    keys: [
      'orchestration run-create',
      'orchestration run-use',
      'orchestration run-current',
      'orchestration run-list',
      'orchestration run-show',
      'orchestration send',
      'orchestration check',
      'orchestration reply',
      'orchestration inbox',
      'orchestration task-create',
      'orchestration task-list',
      'orchestration task-update',
      'orchestration worker-start',
      'orchestration worker-show',
      'orchestration worker-read',
      'orchestration worker-stop',
      'orchestration worker-abandon',
      'orchestration worker-release',
      'orchestration worker-keep-open',
      'orchestration worker-retain',
      'orchestration worker-list',
      'orchestration dispatch',
      'orchestration ask',
      'orchestration approval-answer',
      'orchestration dispatch-show',
      'orchestration coordinator-start',
      'orchestration coordinator-stop',
      'orchestration request-show',
      'orchestration gate-create',
      'orchestration gate-resolve',
      'orchestration gate-list',
      'orchestration reset'
    ],
    load: async () => (await import('./handlers/orchestration.js')).ORCHESTRATION_HANDLERS
  },
  {
    name: 'emulator',
    keys: [
      'emulator list',
      'emulator devices',
      'emulator attach',
      'emulator tap',
      'emulator type',
      'emulator gesture',
      'emulator button',
      'emulator rotate',
      'emulator exec',
      'emulator kill',
      'emulator shutdown',
      'emulator install',
      'emulator launch',
      'emulator permissions',
      'emulator ax',
      'emulator logcat'
    ],
    load: async () => (await import('./handlers/emulator.js')).EMULATOR_HANDLERS
  },
  {
    name: 'computer',
    keys: [
      'computer capabilities',
      'computer list-apps',
      'computer permissions',
      'computer launch-app',
      'computer list-windows',
      'computer get-app-state',
      'computer wait',
      'computer click',
      'computer perform-secondary-action',
      'computer scroll',
      'computer drag',
      'computer type-text',
      'computer press-key',
      'computer hotkey',
      'computer paste-text',
      'computer set-value'
    ],
    load: async () => (await import('./handlers/computer.js')).COMPUTER_HANDLERS
  },
  {
    name: 'agent-hooks',
    keys: ['agent hooks prepare-codex', 'agent hooks status', 'agent hooks off', 'agent hooks on'],
    load: async () => (await import('./handlers/agent-hooks.js')).AGENT_HOOK_HANDLERS
  },
  {
    name: 'agent-launch',
    keys: ['agent launch'],
    load: async () => (await import('./handlers/agent-launch.js')).AGENT_LAUNCH_HANDLERS
  },
  {
    name: 'agent-sessions',
    keys: ['agent list', 'agent show', 'agent read'],
    load: async () => (await import('./handlers/agent-session-commands.js')).AGENT_SESSION_HANDLERS
  },
  {
    name: 'agent-installed',
    keys: ['agent installed'],
    load: async () => (await import('./handlers/agent-installed.js')).AGENT_INSTALLED_HANDLERS
  },
  {
    name: 'agent-models',
    keys: ['agent models'],
    load: async () => (await import('./handlers/agent-models.js')).AGENT_MODEL_HANDLERS
  },
  {
    name: 'agent-send-wait',
    keys: ['agent send', 'agent wait'],
    load: async () => (await import('./handlers/agent-send-wait.js')).AGENT_SEND_WAIT_HANDLERS
  },
  {
    name: 'profile-state',
    keys: ['profile state exports', 'profile state rollback'],
    load: async () => (await import('./handlers/profile-state.js')).PROFILE_STATE_HANDLERS
  },
  {
    name: 'diagnostics',
    keys: ['diagnostics memory', 'terminal-daemon status', 'terminal-daemon restart'],
    load: async () => (await import('./handlers/diagnostics.js')).DIAGNOSTICS_HANDLERS
  },
  {
    name: 'speech',
    keys: ['speech openai-key status', 'speech openai-key set', 'speech openai-key clear'],
    load: async () => (await import('./handlers/speech.js')).SPEECH_HANDLERS
  },
  {
    name: 'introspection',
    keys: ['agent-context'],
    load: async () => (await import('./handlers/introspection.js')).INTROSPECTION_HANDLERS
  },
  {
    name: 'environment',
    keys: [
      'host name',
      'host list',
      'host rm',
      'environment add',
      'environment list',
      'environment show',
      'environment rm'
    ],
    load: async () => (await import('./handlers/environment.js')).ENVIRONMENT_HANDLERS
  },
  {
    name: 'managed-server',
    keys: [
      'environment status',
      'environment update',
      'environment rollback',
      'environment recover',
      'environment stop',
      'environment cancel-stop',
      'environment forget'
    ],
    load: async () => (await import('./handlers/managed-server.js')).MANAGED_SERVER_HANDLERS
  },
  {
    name: 'vm',
    keys: ['vm recipe doctor'],
    load: async () => (await import('./handlers/vm.js')).VM_HANDLERS
  },
  {
    name: 'skills',
    keys: ['skills list', 'skills get', 'skills install', 'skills update'],
    load: async () => (await import('./handlers/skills.js')).SKILL_HANDLERS
  },
  {
    name: 'search',
    keys: ['search'],
    load: async () => (await import('./handlers/search.js')).SEARCH_HANDLERS
  },
  {
    name: 'ports',
    keys: ['ports'],
    load: async () => (await import('./handlers/ports.js')).PORTS_HANDLERS
  },
  {
    name: 'schema',
    keys: ['schema'],
    load: async () => (await import('./public-cli/schema-command.js')).SCHEMA_HANDLERS
  },
  {
    name: 'rpc',
    keys: ['rpc', 'rpc list'],
    load: async () => (await import('./public-cli/rpc-command.js')).RPC_HANDLERS
  },
  {
    name: 'events',
    keys: ['events'],
    load: async () => (await import('./handlers/events.js')).EVENTS_HANDLERS
  },
  ...CHAT_HANDLER_GROUPS,
  ...ADMIN_HANDLER_GROUPS,
  // after every hand-written group, so a hand-written command is never shadowed
  {
    name: 'generated',
    keys: Object.keys(GENERATED_COMMANDS.handlers),
    load: async () => GENERATED_COMMANDS.handlers
  }
]
