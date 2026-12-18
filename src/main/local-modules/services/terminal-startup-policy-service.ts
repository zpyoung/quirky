import { z } from 'zod'
import { localModuleServiceDescriptor } from '../../../shared/local-modules/services'
import { supportsPosixShellStartupCommand } from '../../pty/posix-shell-startup-command'
import { seedStartupPromptSuppressionEnv } from '../../pty/shell-startup-prompt-suppression-env'
import { sharedWorkerRouter } from '../worker-router'
import type { ServiceDefinition } from '../service-router'

const TerminalStartupPolicyInputSchema = z.object({
  shellPath: z.string(),
  hasStartupCommand: z.boolean(),
  envToDelete: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string())
})

const TerminalStartupPolicyResultSchema = z.object({
  supportsStartupCommand: z.boolean(),
  env: z.record(z.string(), z.string())
})

export type TerminalStartupPolicyInput = z.infer<typeof TerminalStartupPolicyInputSchema>
export type TerminalStartupPolicyResult = z.infer<typeof TerminalStartupPolicyResultSchema>

/**
 * Shell launch policy for a PTY: whether the shell can run a queued startup command, and
 * `env` extended with the keys that stop interactive rc-file prompts from swallowing it.
 * Never mutates its input and never touches the process environment.
 */
export function applyTerminalStartupPolicyInstalled(
  input: TerminalStartupPolicyInput
): TerminalStartupPolicyResult {
  const env = { ...input.env }
  seedStartupPromptSuppressionEnv(env, {
    hasStartupCommand: input.hasStartupCommand,
    envToDelete: input.envToDelete
  })
  return { supportsStartupCommand: supportsPosixShellStartupCommand(input.shellPath), env }
}

export const terminalStartupPolicyService: ServiceDefinition<
  TerminalStartupPolicyInput,
  TerminalStartupPolicyResult
> = {
  descriptor: localModuleServiceDescriptor('terminal.startup-policy.v1'),
  input: TerminalStartupPolicyInputSchema,
  output: TerminalStartupPolicyResultSchema,
  outputLabel: 'terminal startup policy',
  installed: applyTerminalStartupPolicyInstalled
}

/** Applies the policy on the active worker, or the installed policy when none is staged. */
export function routeTerminalStartupPolicy(
  input: TerminalStartupPolicyInput
): TerminalStartupPolicyResult | Promise<TerminalStartupPolicyResult> {
  return sharedWorkerRouter().route(terminalStartupPolicyService, input)
}

/** Applies the policy on the active worker and falls back once to the installed policy if it fails. */
export async function applyTerminalStartupPolicyRouted(
  input: TerminalStartupPolicyInput
): Promise<TerminalStartupPolicyResult> {
  try {
    return await routeTerminalStartupPolicy(input)
  } catch {
    return applyTerminalStartupPolicyInstalled(input)
  }
}
