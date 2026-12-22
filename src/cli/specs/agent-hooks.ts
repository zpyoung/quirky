import type { CommandSpec } from '../args'
import { LOCAL_COMMAND_FLAGS } from '../args'

export const AGENT_HOOK_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'hooks', 'prepare-codex'],
    summary: 'Accept the Codex launch preflight that older pane wrappers still call',
    usage: 'quirky agent hooks prepare-codex',
    allowedFlags: [...LOCAL_COMMAND_FLAGS]
  },
  {
    path: ['agent', 'hooks', 'status'],
    summary: 'Show whether Quirky-managed agent status hooks are enabled',
    usage: 'quirky agent hooks status [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    examples: ['quirky agent hooks status', 'quirky agent hooks status --json']
  },
  {
    path: ['agent', 'hooks', 'off'],
    summary: 'Disable Quirky-managed agent status hooks and remove local hook entries',
    usage: 'quirky agent hooks off [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    examples: ['quirky agent hooks off']
  },
  {
    path: ['agent', 'hooks', 'on'],
    summary: 'Enable Quirky-managed agent status hooks',
    usage: 'quirky agent hooks on [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    examples: ['quirky agent hooks on']
  }
]
