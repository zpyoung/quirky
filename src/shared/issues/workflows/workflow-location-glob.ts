function normalizePath(value: string): string {
  return value.startsWith('./') ? value.slice(2) : value
}

type GlobToken =
  | { kind: 'literal'; char: string }
  | { kind: 'any_char' }
  | { kind: 'any_in_segment' }
  | { kind: 'any_path' }
  | { kind: 'any_directories' }

function tokenizeGlob(glob: string): GlobToken[] {
  const tokens: GlobToken[] = []
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index]
    if (char === '*' && glob[index + 1] === '*') {
      if (glob[index + 2] === '/') {
        tokens.push({ kind: 'any_directories' })
        index += 2
      } else {
        tokens.push({ kind: 'any_path' })
        index += 1
      }
    } else if (char === '*') {
      tokens.push({ kind: 'any_in_segment' })
    } else if (char === '?') {
      tokens.push({ kind: 'any_char' })
    } else {
      tokens.push({ kind: 'literal', char })
    }
  }
  return tokens
}

/**
 * Matches a POSIX path against a glob where `*` and `?` stay within one segment and a double
 * star spans segments. A double star followed by a slash also matches zero directories.
 *
 * Runs in O(glob length x path length) so a hostile glob cannot stall the issue write path.
 */
export function matchesLocationGlob(glob: string, path: string): boolean {
  const tokens = tokenizeGlob(normalizePath(glob))
  const target = normalizePath(path)
  // reachable[j]: tokens consumed so far can end with the first j path characters consumed
  let reachable = Array.from({ length: target.length + 1 }, () => false)
  reachable[0] = true
  for (const token of tokens) {
    const next = Array.from({ length: target.length + 1 }, () => false)
    switch (token.kind) {
      case 'literal':
        for (let j = 0; j < target.length; j += 1) {
          next[j + 1] = reachable[j] && target[j] === token.char
        }
        break
      case 'any_char':
        for (let j = 0; j < target.length; j += 1) {
          next[j + 1] = reachable[j] && target[j] !== '/'
        }
        break
      case 'any_in_segment':
        next[0] = reachable[0]
        for (let j = 0; j < target.length; j += 1) {
          next[j + 1] = reachable[j + 1] || (next[j] && target[j] !== '/')
        }
        break
      case 'any_path':
        next[0] = reachable[0]
        for (let j = 0; j < target.length; j += 1) {
          next[j + 1] = reachable[j + 1] || next[j]
        }
        break
      case 'any_directories':
        // zero directories, or any run of characters ending in a slash
        for (let j = 0, startedBefore = false; j <= target.length; j += 1) {
          next[j] = reachable[j] || (startedBefore && target[j - 1] === '/')
          startedBefore ||= reachable[j]
        }
        break
    }
    reachable = next
  }
  return reachable[target.length]
}
