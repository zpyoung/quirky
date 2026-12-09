/** The embedded entry is virtual; Bun running an ordinary script is not a compiled host. */
export function isBunCompiledExecutable(scriptPath = process.argv[1]): boolean {
  return Boolean(process.versions.bun && scriptPath?.startsWith('/$bunfs/'))
}
