import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

export const MCP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['mcp', 'list'],
    summary: "List this host's MCP servers and which agents and workspaces get them",
    usage: 'quirky mcp list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ['Add and edit servers in Settings > MCP Servers. Saved values are never printed.']
  },
  {
    path: ['mcp', 'connect'],
    hidden: true,
    summary: 'Bridge an agent to one of this host’s MCP servers over stdio',
    usage:
      'quirky mcp connect <id> --agent <agent> (--workspace <worktree-id> | --outside-workspace)',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'agent', 'workspace', 'outside-workspace', 'agent-file'],
    positionalArgs: ['id'],
    notes: ['Quirky writes this command into an agent’s MCP config; agents run it, not people.']
  }
]
