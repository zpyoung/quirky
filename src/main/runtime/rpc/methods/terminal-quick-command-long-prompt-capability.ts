// Transitional: remove once no supported release lacks TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY.
//
// A client from before long prompts rejects the whole quick-command list if one prompt is longer
// than its old cap, so the host leaves those commands out of what it publishes to that client.
// Omitting beats trimming: a trimmed copy would run the wrong prompt, and saving it would
// overwrite the stored one.

import type { TerminalQuickCommand } from '../../../../shared/terminal-quick-command-types'
import { isLegacyReadableTerminalQuickCommand } from '../../../../shared/terminal-quick-command-prompt-limit'
import {
  TERMINAL_QUICK_COMMAND_LAUNCH_OPTIONS_CAPABILITY,
  TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY
} from '../../../../shared/terminal-quick-command-capabilities'
import {
  isTerminalAgentQuickCommand,
  type TerminalQuickCommandMutation
} from '../../../../shared/terminal-quick-commands'
import type { RpcContext } from '../core'

type QuickCommandReader = Pick<RpcContext, 'clientKind' | 'clientCapabilities'>

function readsLaunchOptions(ctx: QuickCommandReader): boolean {
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(TERMINAL_QUICK_COMMAND_LAUNCH_OPTIONS_CAPABILITY) === true
  )
}

export function preserveQuickCommandLaunchOptions(
  commands: () => readonly TerminalQuickCommand[],
  mutation: TerminalQuickCommandMutation,
  ctx: QuickCommandReader
): TerminalQuickCommandMutation {
  if (
    readsLaunchOptions(ctx) ||
    mutation.type !== 'upsert' ||
    !isTerminalAgentQuickCommand(mutation.command) ||
    mutation.command.launchOverrides
  ) {
    return mutation
  }
  const command = mutation.command
  const existing = commands().find((entry) => entry.id === command.id)
  return existing &&
    isTerminalAgentQuickCommand(existing) &&
    existing.agent === command.agent &&
    existing.launchOverrides
    ? { type: 'upsert', command: { ...command, launchOverrides: existing.launchOverrides } }
    : mutation
}

function readsLongPrompts(ctx: QuickCommandReader): boolean {
  // An in-process caller is this build; only a negotiated client can predate long prompts.
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY) ===
      true
  )
}

export function projectTerminalQuickCommandsForClient(
  commands: TerminalQuickCommand[],
  ctx: QuickCommandReader
): TerminalQuickCommand[] {
  const readable =
    readsLongPrompts(ctx) || commands.every(isLegacyReadableTerminalQuickCommand)
      ? commands
      : commands.filter(isLegacyReadableTerminalQuickCommand)
  if (
    readsLaunchOptions(ctx) ||
    !readable.some((command) => isTerminalAgentQuickCommand(command) && command.launchOverrides)
  ) {
    return readable
  }
  return readable.map((command) => {
    if (!isTerminalAgentQuickCommand(command) || !command.launchOverrides) {
      return command
    }
    const { launchOverrides: _selection, ...legacy } = command
    return legacy
  })
}
