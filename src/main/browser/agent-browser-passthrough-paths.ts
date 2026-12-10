import { resolve } from 'node:path'
import { splitAgentBrowserCommandLine } from './agent-browser-command-line'

type PathOperands = {
  valueOptions?: readonly string[]
  pathOptions?: readonly string[]
  positional?: (operands: readonly string[]) => readonly number[]
}

// A lone screenshot operand may be either a selector or an output path.
function isLoneScreenshotPath(word: string): boolean {
  if (word.startsWith('./') || word.startsWith('../')) {
    return true
  }
  if (word.startsWith('.') || word.startsWith('#') || word.startsWith('@')) {
    return false
  }
  return word.includes('/') || /\.(png|jpg|jpeg|webp)$/.test(word)
}

const PATH_OPERANDS: Record<string, PathOperands> = {
  screenshot: {
    valueOptions: ['--threshold'],
    positional: (ops) => (ops.length >= 2 ? [1] : isLoneScreenshotPath(ops[0] ?? '') ? [0] : [])
  },
  pdf: { positional: () => [0] },
  download: { positional: () => [1] },
  upload: {
    positional: (ops) => Array.from({ length: Math.max(0, ops.length - 1) }, (_, i) => i + 1)
  },
  trace: { positional: (ops) => (ops[0] === 'stop' ? [1] : []) },
  profiler: { valueOptions: ['--categories'], positional: (ops) => (ops[0] === 'stop' ? [1] : []) },
  record: {
    valueOptions: ['--fps', '--contact-sheet-threshold'],
    positional: (ops) => (ops[0] === 'start' || ops[0] === 'restart' ? [1] : [])
  },
  network: {
    valueOptions: ['--content'],
    positional: (ops) => (ops[0] === 'har' && ops[1] === 'stop' ? [2] : [])
  },
  wait: { pathOptions: ['--download', '-d'] },
  diff: { pathOptions: ['--baseline', '-b', '--output', '-o'] },
  cookies: { pathOptions: ['--curl'] }
}

/** The helper's cwd belongs to its first command, not to every later invocation. */
export function resolveCallerPassthroughPaths(args: string[], cwd: string | undefined): string[] {
  if (cwd) {
    rewritePaths(args, cwd)
  }
  return args
}

function rewritePaths(args: string[], cwd: string): boolean {
  let changed = false
  if (args[0] === 'batch') {
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--bail') {
        continue
      }
      const words = splitAgentBrowserCommandLine(args[i])
      if (rewritePaths(words, cwd)) {
        args[i] = words.map((word) => `"${word.replace(/["\\]/g, '\\$&')}"`).join(' ')
        changed = true
      }
    }
    return changed
  }
  const grammar = PATH_OPERANDS[args[0]]
  if (!grammar) {
    return false
  }
  const convert = (index: number): void => {
    const word = args[index]
    // Keep agent-browser's own home expansion and parsing of empty operands.
    if (word && !word.startsWith('~')) {
      const absolute = resolve(cwd, word)
      changed ||= word !== absolute
      args[index] = absolute
    }
  }
  const positions: number[] = []
  for (let i = 1; i < args.length; i++) {
    const word = args[i]
    if (grammar.pathOptions?.includes(word)) {
      if (args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
        convert(++i)
      }
    } else if (grammar.valueOptions?.includes(word)) {
      i++
    } else if (grammar.positional && !word.startsWith('-')) {
      positions.push(i)
    }
  }
  if (grammar.positional) {
    const operands = positions.map((index) => args[index])
    for (const position of grammar.positional(operands)) {
      const index = positions[position]
      if (index !== undefined) {
        convert(index)
      }
    }
  }
  return changed
}
