import type { RuntimeTerminalWaitBlockedReason } from '../../../../../../shared/runtime-types'
import { describeTerminalWaitBlockedReason } from '../../../../../../shared/terminal-wait-blocked-reason-legacy-alias'

const UPDATE_PROMPT_REASONS: ReadonlySet<RuntimeTerminalWaitBlockedReason> = new Set([
  'agent-update-prompt',
  'codex-update-prompt'
])

/**
 * Why a worker's agent never became ready, phrased for the coordinator that has to act on it. Keeps
 * the `Agent startup blocked: <reason>` prefix older readers match on, then says what is on screen
 * and how to get past it, so nobody has to read the terminal to find out.
 */
export function workerStartupBlockedMessage(
  reason: RuntimeTerminalWaitBlockedReason,
  agent: string | undefined,
  terminalHandle: string
): string {
  const prefix = `Agent startup blocked: ${describeTerminalWaitBlockedReason(reason)}.`
  const cli = agent ? `The ${agent} CLI` : 'The agent CLI'
  if (UPDATE_PROMPT_REASONS.has(reason)) {
    return `${prefix} ${cli} is showing its own update prompt, which Quirky never answers because Enter would run the update. Update it outside Quirky, or skip the prompt once in terminal ${terminalHandle}, then start the worker again, or start it with another agent.`
  }
  return `${prefix} ${cli} is waiting on a startup prompt in terminal ${terminalHandle}; read it with \`quirky terminal read --terminal ${terminalHandle}\`.`
}
