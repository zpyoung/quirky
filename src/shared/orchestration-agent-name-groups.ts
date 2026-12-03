/** The `@<agent>` orchestration group names, which address every pane running that agent. */
export const ORCHESTRATION_AGENT_NAME_GROUPS = [
  'claude',
  'openclaude',
  'codex',
  'opencode',
  'mimo',
  'gemini',
  'droid',
  'grok',
  'cursor'
] as const

export type OrchestrationAgentNameGroup = (typeof ORCHESTRATION_AGENT_NAME_GROUPS)[number]

/** Group addresses that are not agent names. `worktree` is the `@worktree:<id>` prefix. */
export const ORCHESTRATION_FIXED_GROUP_NAMES = ['all', 'idle', 'worktree'] as const
