import type { CommandSpec } from '../args'

const targetFlags = ['instance', 'json', 'local-build-manifest']
const selectionFlags = ['selection', 'root', 'replace', 'expected-revision', ...targetFlags]
const bindingFlags = ['id', ...targetFlags]
const targetUsage = '[--instance <desktop-id>] [--json]'
const selectionUsage = `<selection> [--root <directory>] [--replace <id> --expected-revision <n>] ${targetUsage}`
const manifestNote =
  '--local-build-manifest <path> is added by local CLI build wrappers; do not pass it by hand.'
const selectionNotes = [
  'Pass a file, directory or quoted glob relative to your current directory. With --root, the selection is relative to that root instead.',
  'To replace a binding, pass its ID and the graph revision shown by quirky dev status.'
]

const DEV_SPECS: CommandSpec[] = [
  {
    path: ['dev', 'status'],
    summary: 'Show local module bindings, graph revision and window status',
    usage: `quirky dev status ${targetUsage}`,
    allowedFlags: targetFlags,
    notes: [
      'Without --instance, uses the active profile. If more than one instance matches, the error lists the IDs.',
      'Use --instance <desktop-id> (for example, desktop-1234) to select a running desktop instance for this macOS user, even on another profile.'
    ]
  },
  {
    path: ['dev', 'mode'],
    destructive: true,
    summary: 'Request a transition to or from the local development renderer',
    usage: `quirky dev mode <on|off> ${targetUsage}`,
    allowedFlags: ['state', ...targetFlags],
    positionalArgs: ['state'],
    notes: ['Confirm the transition in Quirky. Turning the mode off clears local bindings.']
  },
  {
    path: ['dev', 'preview'],
    summary: 'Show which local modules would be attached, without approving or building them',
    usage: `quirky dev preview ${selectionUsage}`,
    allowedFlags: selectionFlags,
    positionalArgs: ['selection'],
    notes: selectionNotes,
    examples: ["quirky dev preview './src/renderer/src/components/sidebar/*.tsx'"]
  },
  {
    path: ['dev', 'attach'],
    summary: 'Request approval to watch and reload local modules',
    usage: `quirky dev attach ${selectionUsage}`,
    allowedFlags: selectionFlags,
    positionalArgs: ['selection'],
    notes: [
      ...selectionNotes,
      'Turn on local development mode first. Approve the source in Quirky; the CLI cannot approve it for you.'
    ],
    examples: ['quirky dev attach ./src/renderer/src/components/sidebar/SidebarFilter.tsx']
  },
  {
    path: ['dev', 'rollback'],
    summary: 'Restore the previous good revision of a binding and pause updates',
    usage: `quirky dev rollback <id> ${targetUsage}`,
    allowedFlags: bindingFlags,
    positionalArgs: ['id']
  },
  {
    path: ['dev', 'resume'],
    summary: 'Resume updates for a paused binding',
    usage: `quirky dev resume <id> ${targetUsage}`,
    allowedFlags: bindingFlags,
    positionalArgs: ['id']
  },
  {
    path: ['dev', 'detach'],
    destructive: true,
    summary: 'Remove a local module binding',
    usage: `quirky dev detach <id> [--cascade] ${targetUsage}`,
    allowedFlags: [...bindingFlags, 'cascade'],
    booleanFlags: ['cascade'],
    positionalArgs: ['id'],
    notes: ['Use --cascade to also remove bindings that cannot run without this one.']
  },
  {
    path: ['dev', 'reset'],
    destructive: true,
    summary: 'Detach every local binding and restore the installed modules',
    usage: `quirky dev reset ${targetUsage}`,
    allowedFlags: targetFlags
  },
  {
    path: ['dev', 'explain'],
    summary: 'Explain how Quirky would activate a module, without approving or building anything',
    usage: 'quirky dev explain <path> [--root <directory>] [--instance <desktop-id>] [--json]',
    allowedFlags: ['path', 'root', ...targetFlags],
    positionalArgs: ['path'],
    notes: [
      'Pass a file relative to your current directory. With --root, the path is relative to that root instead.',
      'Shows the module target, classification, import chain, affected windows and importer count.'
    ],
    examples: ['quirky dev explain ./src/renderer/src/components/sidebar/SidebarFilter.tsx']
  },
  {
    path: ['dev', 'plan'],
    summary: 'Show the exact plan a binding needs before its staged change can apply',
    usage: `quirky dev plan <id> ${targetUsage}`,
    allowedFlags: bindingFlags,
    positionalArgs: ['id']
  },
  {
    path: ['dev', 'apply'],
    destructive: true,
    summary: 'Request that a staged plan be applied',
    usage: `quirky dev apply <plan-id> [--route <refresh|remount|replace-service|reload-windows|isolated-build>] ${targetUsage}`,
    allowedFlags: ['plan-id', 'route', ...targetFlags],
    positionalArgs: ['plan-id'],
    notes: [
      'Get the plan ID from quirky dev plan or quirky dev status.',
      'Quirky asks for native consent when the plan needs it; the CLI cannot approve it for you.',
      'A stale plan is refused. Pass --route to use a less disruptive route the plan lists as an alternative.'
    ]
  }
]

export const DEV_COMMAND_SPECS: CommandSpec[] = DEV_SPECS.map((spec) => ({
  ...spec,
  notes: [...(spec.notes ?? []), manifestNote]
}))
