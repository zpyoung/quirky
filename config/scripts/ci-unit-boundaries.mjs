const environments = [
  ['mobile', /^(?:mobile\/|src\/main\/runtime\/mobile-)/],
  [
    'plugin',
    /^(?:plugins\/|src\/(?:packages\/plugin-sdk\/|main\/(?:plugins|chat-plugin)\/|renderer\/src\/components\/chat-plugin\/))/
  ],
  [
    'ssh',
    /^src\/(?:main\/(?:ssh|managed-server)\/|renderer\/src\/(?:ssh\/|runtime\/(?:paired-host-|remote-runtime-)))/
  ],
  ['persistence', /^src\/main\/(?:persistence|quirky-profiles|sqlite|foreign-sqlite-readers)\//],
  [
    'terminal',
    /^src\/(?:main\/(?:daemon|pty|providers)\/|renderer\/src\/(?:components\/terminal-pane\/|lib\/pane-manager\/|store\/terminals\/))/
  ],
  [
    'agent',
    /^src\/main\/(?:agent-[^/]+|(?:claude|codex|cursor|grok|opencode)(?:-[^/]+)?|native-chat|provider-process|provider-relay)\//
  ],
  ['renderer', /^src\/renderer\/src\//],
  ['host', /^src\/(?:main|preload|relay)\//],
  ['cli', /^src\/cli\//],
  ['shared', /^src\/(?:shared|packages|types)\//],
  ['tooling', /^(?:config|tests)\//]
]

export function unitEnvironment(file) {
  for (const [environment, matches] of environments) {
    if (matches.test(file)) {
      return environment
    }
  }
  return /^src\/[^/]+$/.test(file) ? 'source' : 'unknown'
}

export function needsFullUnitEnvironment(environment) {
  return ['mobile', 'plugin', 'ssh', 'persistence', 'unknown'].includes(environment)
}

// Shared modules and loose top-level inputs have no private runtime boundary.
export function mayReadUnitEnvironment(reader, changed) {
  return (
    changed === 'shared' ||
    changed === 'source' ||
    reader === changed ||
    reader === 'unknown' ||
    reader === 'source' ||
    reader === 'tooling'
  )
}
