import {
  resolveClaudeCommand as resolveStockClaudeCommand,
  resolveCodexCommand as resolveStockCodexCommand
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

type ResolveCommandOptions = Parameters<typeof resolveStockClaudeCommand>[0]

export function resolveClaudeCommand(options?: ResolveCommandOptions): string {
  return orUseManagedAgentCopy('claude', resolveStockClaudeCommand(options))
}

export function resolveCodexCommand(options?: ResolveCommandOptions): string {
  return orUseManagedAgentCopy('codex', resolveStockCodexCommand(options))
}
