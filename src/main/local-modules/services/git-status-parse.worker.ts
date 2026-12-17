type Entry = {
  path: string
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'copied'
  area: 'staged' | 'unstaged' | 'untracked'
  oldPath?: string
  submodule?: { commitChanged: boolean; trackedChanges: boolean; untrackedChanges: boolean }
}

type StatusRecord = { type: 'entry'; entry: Entry } | { type: 'unmerged'; line: string }

type Branch = {
  head?: string
  branch?: string
  upstreamName?: string
  upstreamAheadBehind?: { ahead: number; behind: number }
}

/** Standalone twin of src/shared/git-status-porcelain-parser.ts; a worker cannot import it. */
function decodeCQuotedPath(value: string): string {
  if (value.length < 2 || value[0] !== '"' || value.at(-1) !== '"') {
    return value
  }
  const simple: { [escape: string]: string } = {
    a: '\u0007',
    b: '\b',
    f: '\f',
    n: '\n',
    r: '\r',
    t: '\t',
    v: '\v',
    '\\': '\\',
    '"': '"'
  }
  let decoded = ''
  for (let index = 1; index < value.length - 1; index += 1) {
    const char = value[index]
    if (char !== '\\') {
      decoded += char
      continue
    }
    index += 1
    const escaped = value[index]
    if (Object.hasOwn(simple, escaped)) {
      decoded += simple[escaped]
    } else if (/[0-7]/.test(escaped)) {
      const bytes: number[] = []
      let octalStart = index
      while (octalStart < value.length - 1) {
        let octal = value[octalStart]
        let octalEnd = octalStart
        while (
          octalEnd + 1 < value.length - 1 &&
          octal.length < 3 &&
          /[0-7]/.test(value[octalEnd + 1])
        ) {
          octalEnd += 1
          octal += value[octalEnd]
        }
        bytes.push(Number.parseInt(octal, 8))
        index = octalEnd
        if (value[index + 1] !== '\\' || !/[0-7]/.test(value[index + 2] ?? '')) {
          break
        }
        octalStart = index + 2
      }
      decoded += new TextDecoder('utf-8', { ignoreBOM: true }).decode(Uint8Array.from(bytes))
    } else {
      decoded += escaped
    }
  }
  return decoded
}

function statusOf(char: string): Entry['status'] {
  switch (char) {
    case 'A':
      return 'added'
    case 'D':
      return 'deleted'
    case 'R':
      return 'renamed'
    case 'C':
      return 'copied'
    default:
      return 'modified'
  }
}

function submoduleOf(
  field: string | undefined,
  statusChar: string
): { submodule?: Entry['submodule'] } {
  if (!field?.startsWith('S')) {
    return {}
  }
  return {
    submodule: {
      commitChanged: field[1] === 'C' || (field === 'S...' && statusChar === 'M'),
      trackedChanges: field[2] === 'M',
      untrackedChanges: field[3] === 'U'
    }
  }
}

function changedEntries(line: string): Entry[] {
  const parts = line.split(' ')
  const xy = parts[1]
  const isRename = line.startsWith('2 ')
  let path: string
  let oldPath: string | undefined
  if (isRename) {
    const tabParts = line.split('\t')
    path = decodeCQuotedPath(tabParts[0].split(' ').slice(9).join(' '))
    oldPath = decodeCQuotedPath(tabParts.slice(1).join('\t'))
  } else {
    path = decodeCQuotedPath(parts.slice(8).join(' '))
  }
  const entries: Entry[] = []
  const areas = [
    [xy[0], 'staged'],
    [xy[1], 'unstaged']
  ] as const
  for (const [char, area] of areas) {
    if (char !== '.') {
      entries.push({
        path,
        status: statusOf(char),
        area,
        ...(oldPath === undefined ? {} : { oldPath }),
        ...submoduleOf(parts[2], char)
      })
    }
  }
  return entries
}

/** Parses complete `git status --porcelain=v2 --branch` output; `limit` 0 disables the entry cap. */
export function run(input: { text: string; limit: number }) {
  const { text, limit } = input
  const branch: Branch = {}
  const records: StatusRecord[] = []
  const ignoredPaths: string[] = []
  let count = 0
  let stoppedEarly = false

  function parseLine(line: string): void {
    if (line.startsWith('# branch.oid ')) {
      branch.head = line.slice('# branch.oid '.length).trim()
    } else if (line.startsWith('# branch.head ')) {
      const head = line.slice('# branch.head '.length).trim()
      branch.branch = head && head !== '(detached)' ? `refs/heads/${head}` : undefined
    } else if (line.startsWith('# branch.upstream ')) {
      branch.upstreamName = line.slice('# branch.upstream '.length).trim() || undefined
    } else if (line.startsWith('# branch.ab ')) {
      const match = line.match(/^# branch\.ab \+(\d+) -(\d+)$/)
      if (match) {
        branch.upstreamAheadBehind = {
          ahead: Number.parseInt(match[1], 10),
          behind: Number.parseInt(match[2], 10)
        }
      }
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      for (const entry of changedEntries(line)) {
        count += 1
        records.push({ type: 'entry', entry })
      }
    } else if (line.startsWith('? ')) {
      count += 1
      records.push({
        type: 'entry',
        entry: { path: decodeCQuotedPath(line.slice(2)), status: 'untracked', area: 'untracked' }
      })
    } else if (line.startsWith('! ')) {
      ignoredPaths.push(decodeCQuotedPath(line.slice(2)))
    } else if (line.startsWith('u ')) {
      count += 1
      records.push({ type: 'unmerged', line })
    }
  }

  let start = 0
  while (start < text.length) {
    const newline = text.indexOf('\n', start)
    if (newline === -1) {
      parseLine(text.slice(start))
      break
    }
    const end = newline > start && text.charCodeAt(newline - 1) === 13 ? newline - 1 : newline
    if (end > start) {
      parseLine(text.slice(start, end))
    }
    start = newline + 1
    if (limit !== 0 && count > limit) {
      stoppedEarly = true
      break
    }
  }

  const entries: Entry[] = []
  const unmergedLines: string[] = []
  for (const record of records) {
    if (record.type === 'entry') {
      entries.push(record.entry)
    } else {
      unmergedLines.push(record.line)
    }
  }
  return {
    entries,
    ignoredPaths,
    unmergedLines,
    statusRecords: records,
    branch,
    statusLength: count,
    stoppedEarly
  }
}
