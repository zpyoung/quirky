import { GLOBAL_FLAGS, LOCAL_COMMAND_FLAGS, type CommandSpec } from '../args'

function command(verb: string, summary: string, argument?: string, local = false): CommandSpec {
  const flags = local ? LOCAL_COMMAND_FLAGS : GLOBAL_FLAGS
  return {
    path: ['plugin', verb],
    summary,
    usage: [
      `quirky plugin ${verb}`,
      argument ? `<${argument}>` : '',
      verb === 'track' ? '--branch <branch> --public-key <Ed25519 SPKI base64>' : '',
      verb === 'create' ? '--publisher <publisher>' : '',
      '[--json]'
    ]
      .filter(Boolean)
      .join(' '),
    allowedFlags: [
      ...flags,
      ...(argument ? [argument] : []),
      ...(verb === 'track' ? ['branch', 'public-key'] : []),
      ...(verb === 'create' ? ['publisher'] : [])
    ],
    positionalArgs: argument ? [argument] : []
  }
}
export const PLUGIN_COMMAND_SPECS = [
  {
    ...command('tools', 'Show a plugin’s skill and tools for a project', 'key'),
    usage: 'quirky plugin tools <key> --project <key> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'project']
  },
  {
    ...command('call', 'Run a project tool contributed by a plugin', 'key'),
    usage: 'quirky plugin call <key> <tool> --project <key> [--input <json>] [--json]',
    positionalArgs: ['key', 'tool'],
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'tool', 'project', 'input']
  },
  {
    ...command('mcp', 'Serve a plugin’s project tools over MCP stdio', 'key'),
    usage: 'quirky plugin mcp <key> --project <key>',
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'project']
  },
  {
    ...command('chat', 'List or invoke a tool of this chat’s workflow', 'tool'),
    usage: 'quirky plugin chat <tool|list> [--file <path>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'tool', 'file']
  },
  {
    ...command('grant', 'Replace the projects a plugin may use on this host', 'key'),
    usage: 'quirky plugin grant <key> --project <projectKey> [--project <projectKey> ...] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'project'],
    repeatableFlags: ['project']
  },
  command('create', 'Create a TypeScript plugin with a local SDK', 'name', true),
  command('pack', 'Publish an immutable plugin release tree', undefined, true),
  command('dev', 'Rebuild a linked plugin in the foreground', undefined, true),
  command('link', 'Register a development project for owner review', 'path'),
  command('install', 'Install a release folder or Git URL with an explicit ref', 'source'),
  command('track', 'Request review of signed branch updates for a pinned Git install', 'key'),
  command('update', 'Check a signed release and resume tracking', 'key'),
  command('untrack', 'Return to pinned content review', 'key'),
  command('status', 'Show the current plugin revision', 'key'),
  command('pause', 'Pin the current development build', 'key'),
  command('resume', 'Follow the latest completed development build', 'key'),
  command('reload', 'Refresh the plugin catalog', 'key'),
  command('unlink', 'Remove a development override', 'key'),
  command('rollback', 'Select a retained plugin revision', 'key')
]
