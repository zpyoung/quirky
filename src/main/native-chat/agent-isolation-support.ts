import { isTuiAgent } from '../../shared/tui-agent-config'
import { TUI_AGENT_DISPLAY_NAMES } from '../../shared/tui-agent-display-names'

/** Written and tested, but never seen to work on a Mac where Claude is signed in. */
export const CLAUDE_ISOLATION_UNPROVEN =
  "Not proven yet on a Mac where Claude is signed in: that Claude still signs in, that files outside the workspace can't be read, that a chat that only reads gets no other tools, that the network is closed to shell commands, that commits work, and that a stage can be handed over."

/** Why Quirky can't start this agent without the person's own settings, or null for Claude. */
export function agentIsolationProblem(agent: string): string | null {
  switch (agent) {
    case 'claude':
      return null
    case 'codex':
      return "Codex always has a shell and reads its own settings, so Quirky can't isolate it."
    case 'antigravity':
      return "Antigravity runs the project's own hooks and tools without asking, so Quirky can't isolate it."
    default: {
      const name = isTuiAgent(agent) ? TUI_AGENT_DISPLAY_NAMES[agent] : agent
      return `Quirky can't check that ${name} leaves your own settings and keys out, so it can't isolate it.`
    }
  }
}

/** Why Quirky can't hold this agent to tools that only read, or null for Claude. */
export function agentReadOnlyProblem(agent: string): string | null {
  switch (agent) {
    case 'claude':
    case 'codex':
    case 'antigravity':
      return agentIsolationProblem(agent)
    case 'omp':
      return "omp keeps a shell here, so Quirky can't make it read-only for this."
    default: {
      const name = isTuiAgent(agent) ? TUI_AGENT_DISPLAY_NAMES[agent] : agent
      return `Quirky can't check that ${name} only reads.`
    }
  }
}
