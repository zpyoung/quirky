const REGEX_SPECIALS = /[.+^${}()|[\]\\]/

function normalizePath(value: string): string {
  return value.startsWith('./') ? value.slice(2) : value
}

function globToRegExp(glob: string): RegExp {
  let source = ''
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index]
    if (char === '*' && glob[index + 1] === '*') {
      if (glob[index + 2] === '/') {
        source += '(?:.*/)?'
        index += 2
      } else {
        source += '.*'
        index += 1
      }
    } else if (char === '*') {
      source += '[^/]*'
    } else if (char === '?') {
      source += '[^/]'
    } else {
      source += REGEX_SPECIALS.test(char) ? `\\${char}` : char
    }
  }
  return new RegExp(`^${source}$`)
}

/**
 * Matches a POSIX path against a glob where `*` and `?` stay within one segment and a double
 * star spans segments. A double star followed by a slash also matches zero directories.
 */
export function matchesLocationGlob(glob: string, path: string): boolean {
  return globToRegExp(normalizePath(glob)).test(normalizePath(path))
}
