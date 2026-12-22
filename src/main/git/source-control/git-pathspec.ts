/** Ceiling on argv entries per invocation. */
const BULK_CHUNK_SIZE = 100

/**
 * ARG_MAX is 256KB on macOS and 2MB on Linux, shared with the environment block. Half the macOS
 * floor keeps a local or SSH-host invocation clear of E2BIG.
 */
const COMMAND_LINE_BUDGET = 128_000

export function literalPathspec(filePath: string): string {
  return `:(literal)${filePath}`
}

/** Bytes these args take in argv, counting each NUL terminator. */
function argvBytes(args: readonly string[]): number {
  return args.reduce((total, arg) => total + Buffer.byteLength(arg) + 1, 0)
}

/**
 * Split a bulk pathspec operation into invocations the host can actually spawn.
 *
 * Chunks split only between whole pathspecs, and a pathspec that alone exceeds
 * the budget still ships alone rather than being dropped or truncated. If an
 * invocation fails partway through, the earlier chunks stay applied: every
 * operation here is idempotent and per-path, so `git status` shows the true
 * state and re-running converges.
 */
export function bulkPathspecCommands(
  leadingArgs: readonly string[],
  filePaths: readonly string[],
  toPathspec: (filePath: string) => string = literalPathspec
): string[][] {
  const baseLength = argvBytes(['git', ...leadingArgs])
  const commands: string[][] = []
  let pathspecs: string[] = []
  let length = baseLength
  for (const filePath of filePaths) {
    const pathspec = toPathspec(filePath)
    const cost = argvBytes([pathspec])
    if (
      pathspecs.length > 0 &&
      (pathspecs.length >= BULK_CHUNK_SIZE || length + cost > COMMAND_LINE_BUDGET)
    ) {
      commands.push([...leadingArgs, ...pathspecs])
      pathspecs = []
      length = baseLength
    }
    pathspecs.push(pathspec)
    length += cost
  }
  if (pathspecs.length > 0) {
    commands.push([...leadingArgs, ...pathspecs])
  }
  return commands
}
