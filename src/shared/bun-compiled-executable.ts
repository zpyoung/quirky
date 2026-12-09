/** The embedded entry is virtual; Bun running an ordinary script is not a compiled host. */
export function isBunCompiledExecutable(scriptPath = process.argv[1]): boolean {
  return Boolean(process.versions.bun && scriptPath?.startsWith('/$bunfs/'))
}

// Ignore project config if the CLI or an auxiliary process starts in a workspace.
export const BUN_STANDALONE_INTERPRETER_ARGS = ['--no-env-file', '--config=/dev/null'] as const
