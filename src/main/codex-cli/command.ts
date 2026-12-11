import {
  resolveClaudeCommand as resolveStockClaudeCommand,
  resolveCodexCommand as resolveStockCodexCommand,
  resolveCliCommandAsync,
  type ResolveCommandOptions
} from '../../shared/node-cli-command-resolution'
import { orUseManagedAgentCopy } from '../managed-agent-cli/managed-agent-cli-registry'

export {
  getVersionManagerBinPaths,
  pathEnvRelativeTo,
  resolveCliCommand,
  resolveCliCommands,
  resolveExecutableCommand,
  withCliRuntimeOnPath
} from '../../shared/node-cli-command-resolution'

export function resolveClaudeCommand(options?: ResolveCommandOptions): string {
  return orUseManagedAgentCopy('claude', resolveStockClaudeCommand(options))
}

export function resolveCodexCommand(options?: ResolveCommandOptions): string {
  return orUseManagedAgentCopy('codex', resolveStockCodexCommand(options))
}

export async function resolveClaudeCommandAsync(options?: ResolveCommandOptions): Promise<string> {
  return orUseManagedAgentCopy('claude', await resolveCliCommandAsync('claude', options))
}

export async function resolveCodexCommandAsync(options?: ResolveCommandOptions): Promise<string> {
  return orUseManagedAgentCopy('codex', await resolveCliCommandAsync('codex', options))
}
