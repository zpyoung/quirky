import type { LoopAgentPlan } from '../../shared/fork-loops/loop-agent-plan'

/** The loop's own Claude, and a Codex that may take over. */
export const TWO_AGENTS: LoopAgentPlan = {
  version: 1,
  exploration: 'other-agents',
  pool: [{ id: 'second', agent: 'codex', model: 'gpt-5.5-codex', permissionMode: 'ask' }],
  maxChanges: 4
}
