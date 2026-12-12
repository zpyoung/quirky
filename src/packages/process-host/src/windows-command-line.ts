function quote(value: string, cmd: boolean): string {
  const escaped = value.replace(/\\+["%]?|["%]/g, (match, offset: number) => {
    const next = match.at(-1)
    if (next === '"' || (cmd && next === '%')) {
      const slashes = match.slice(0, -1)
      // Doubling literal quotes preserves cmd.exe's quote parity.
      return slashes + slashes + (next === '"' ? '""' : '"^%"')
    }
    if (next === '\\' && offset + match.length === value.length) {
      return match + match
    }
    return match
  })
  return `"${escaped}"`
}

export function quoteWindowsArgument(value: string): string {
  return quote(value, false)
}

export function quoteWindowsCmdArgument(value: string): string {
  return quote(value, true)
}

export function parseWindowsCommandLine(line: string): string[] {
  const args: string[] = []
  const special = /\\+"?|"|[ \t]+/g
  let quoted = false
  let arg: string | undefined
  let offset = 0
  for (let token = special.exec(line); token; token = special.exec(line)) {
    const literal = line.slice(offset, token.index)
    if (literal) {
      arg = (arg ?? '') + literal
    }
    const text = token[0]
    if (text.endsWith('"')) {
      const slashes = text.length - 1
      arg = (arg ?? '') + '\\'.repeat(Math.floor(slashes / 2))
      if (slashes % 2) {
        arg += '"'
      } else if (quoted && line[special.lastIndex] === '"') {
        arg += '"'
        special.lastIndex++
      } else {
        quoted = !quoted
      }
    } else if (quoted || text[0] === '\\') {
      arg = (arg ?? '') + text
    } else if (arg !== undefined) {
      args.push(arg)
      arg = undefined
    }
    offset = special.lastIndex
  }
  const remaining = line.slice(offset)
  if (remaining || arg !== undefined) {
    args.push((arg ?? '') + remaining)
  }
  return args
}

export class WindowsCmdLineBreakError extends Error {
  constructor() {
    super('cmd.exe cannot receive an argument containing a line break')
    this.name = 'WindowsCmdLineBreakError'
  }
}

export function validateWindowsCmdArguments(values: readonly string[]): void {
  if (values.some((value) => /[\r\n]/.test(value))) {
    throw new WindowsCmdLineBreakError()
  }
}

export function buildWindowsCmdShimCommandLine(program: string, args: readonly string[]): string {
  const argv = [program, ...args]
  validateWindowsCmdArguments(argv)
  return `/d /v:off /s /c "${argv.map(quoteWindowsCmdArgument).join(' ')}"`
}

export function isCmdInterpretedProgram(program: string): boolean {
  const extension = program.slice(-4).toLowerCase()
  return extension === '.cmd' || extension === '.bat'
}
