export type GateSelectionInput = {
  build: string | null
  targetedTest: string | null
  testGlob: string | null
  acceptance: string[][]
  ownedScope: string[]
  changedPaths: string[]
  testFilesAtHead: string[]
  grepHits: (token: string) => string[]
}

export type GateSelection = { commands: string[]; unguarded: string[] }

const STEM_EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '.py']
const EXCLUDED_STEMS = new Set(['index', '__init__'])

const PLAIN_PATH = /^[A-Za-z0-9._/@+-]+$/

/** Renders a committed path as one POSIX shell word; plain paths stay bare. */
function shellQuotePath(path: string): string {
  return PLAIN_PATH.test(path) ? path : `'${path.replaceAll("'", `'"'"'`)}'`
}

function escapeRegexChar(char: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(char) ? `\\${char}` : char
}

function globToRegExp(glob: string): RegExp {
  let source = ''
  let braceDepth = 0
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]
    if (char === '*') {
      if (glob[i + 1] === '*') {
        i++
        if (glob[i + 1] === '/') {
          i++
          source += '(?:.*/)?'
        } else {
          source += '.*'
        }
      } else {
        source += '[^/]*'
      }
    } else if (char === '?') {
      source += '[^/]'
    } else if (char === '{') {
      braceDepth++
      source += '(?:'
    } else if (char === '}' && braceDepth > 0) {
      braceDepth--
      source += ')'
    } else if (char === ',' && braceDepth > 0) {
      source += '|'
    } else {
      source += escapeRegexChar(char)
    }
  }
  return new RegExp(`^${source}$`)
}

function pathTokens(path: string): string[] {
  const tokens = [path]
  const parts = path.split('/')
  if (parts.length >= 3) {
    tokens.push(parts[1])
  }
  const name = parts.at(-1) ?? ''
  const ext = STEM_EXTENSIONS.find((candidate) => name.endsWith(candidate))
  if (ext) {
    const stem = name.slice(0, -ext.length)
    if (stem !== '' && !EXCLUDED_STEMS.has(stem)) {
      tokens.push(stem)
    }
  }
  return tokens
}

function bytewiseCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Chooses the gate commands for a set of changes: build, the tasks' acceptance commands, and one
 * targeted test run over owned and grep-guarded test files. Changed non-test paths whose tokens
 * match no test file at head are returned as `unguarded`.
 */
export function selectGate(input: GateSelectionInput): GateSelection {
  const commands: string[] = []
  const pushUnique = (command: string): void => {
    if (!commands.includes(command)) {
      commands.push(command)
    }
  }
  if (input.build) {
    pushUnique(input.build)
  }
  for (const task of input.acceptance) {
    for (const command of task) {
      pushUnique(command)
    }
  }

  const matcher = input.testGlob ? globToRegExp(input.testGlob) : null
  const isTestFile = (path: string): boolean => matcher?.test(path) ?? false
  const testFilesAtHead = new Set(input.testFilesAtHead)

  const selected = new Set<string>()
  for (const path of input.ownedScope) {
    if (isTestFile(path) && testFilesAtHead.has(path)) {
      selected.add(path)
    }
  }

  const unguarded: string[] = []
  for (const path of input.changedPaths) {
    if (isTestFile(path)) {
      continue
    }
    let guarded = false
    for (const token of pathTokens(path)) {
      for (const hit of input.grepHits(token)) {
        if (isTestFile(hit) && testFilesAtHead.has(hit)) {
          selected.add(hit)
          guarded = true
        }
      }
    }
    if (!guarded) {
      unguarded.push(path)
    }
  }

  if (input.targetedTest && selected.size > 0) {
    const files = [...selected].sort(bytewiseCompare)
    pushUnique(`${input.targetedTest} ${files.map(shellQuotePath).join(' ')}`)
  }
  return { commands, unguarded }
}
