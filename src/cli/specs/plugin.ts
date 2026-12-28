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
    ...command('turn-on', 'Turn the plugin system on, on a host with no window'),
    notes: [
      'For quirkyd, or quirky serve with no window. A host running the desktop app turns plugins on in Settings → Plugins.',
      'Bundled plugins are installed but stay off until you grant projects and approve each one.'
    ]
  },
  {
    ...command('grant', 'Replace the projects a plugin may use on this host', 'key'),
    usage:
      'quirky plugin grant <key> --project <projectKey> [--project <projectKey> ...] [--auto-grant-future | --no-auto-grant-future] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'project', 'auto-grant-future', 'no-auto-grant-future'],
    booleanFlags: ['auto-grant-future', 'no-auto-grant-future'],
    repeatableFlags: ['project']
  },
  {
    ...command('approve', 'Approve a plugin’s agents, their extensions and chat views', 'key'),
    usage:
      'quirky plugin approve <plugin key> [--agent <id> | --view <id> | --extension <agent id> (--module <id> ... [--allow-untested] [--cards <when>] | --cards <when> | --off)]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'key',
      'agent',
      'view',
      'extension',
      'module',
      'allow-untested',
      'cards',
      'off'
    ],
    repeatableFlags: ['module'],
    booleanFlags: ['allow-untested', 'off'],
    notes: [
      'On a host running the desktop app, asks in the app, or in its next window if none is open, and decides nothing here.',
      'On quirkyd, or quirky serve with no window, shows each part and asks you to type yes, which needs an interactive terminal. No flag skips the question.',
      'These are guards, not a barrier: an agent running as you on such a host could still call the runtime or edit your settings.',
      'Chat views are approved only on the desktop that shows them.',
      'An agent’s extension runs inside the agent with its full access. Its modules stay off until you name them, and --off turns them all off.',
      '--cards text, on-request or automatic says when the agent may show reports; alone, it changes nothing else and open chats follow at once.'
    ]
  },
  {
    ...command('models', 'Show the AI models an agent may use on this host', 'key'),
    usage: 'quirky plugin models <plugin key> [--agent <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'agent']
  },
  {
    ...command('approve-model', 'Let an agent use an AI model with your key', 'key'),
    usage:
      'quirky plugin approve-model <plugin key> --model <provider/model> --context-window <tokens> [--rates <in,out[,cache read,cache write]> | --flat] [--endpoint <url>] [--protocol <messages|chat>] [--effort <effort> ...] [--max-output <tokens>] [--daily-limit <dollars>] [--allow-unattended | --no-unattended] [--agent <id>]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'key',
      'agent',
      'model',
      'context-window',
      'rates',
      'flat',
      'endpoint',
      'protocol',
      'effort',
      'max-output',
      'daily-limit',
      'allow-unattended',
      'no-unattended'
    ],
    repeatableFlags: ['effort'],
    booleanFlags: ['flat', 'allow-unattended', 'no-unattended'],
    notes: [
      'For quirkyd, or quirky serve with no window, on the computer that runs the agent. Asks you to type yes and then for the key, which needs an interactive terminal.',
      'The key is sealed on that computer. The agent’s program, chats, exports and other computers never receive it.',
      'Subscription sign-ins are not supported. Approving a model again replaces its key and choices.'
    ]
  },
  {
    ...command('remove-model', 'Stop an agent using an AI model and delete its key', 'key'),
    usage:
      'quirky plugin remove-model <plugin key> --model <provider/model> [--agent <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'agent', 'model']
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
  {
    ...command('unlink', 'Remove a development override', 'key'),
    usage: 'quirky plugin unlink <key> [--stop-running] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'stop-running'],
    booleanFlags: ['stop-running'],
    notes: [
      'Refused with plugin_agent_busy while one of the plugin’s agents is running a turn; --stop-running stops the turn.'
    ]
  },
  command('rollback', 'Select a retained plugin revision', 'key')
]
