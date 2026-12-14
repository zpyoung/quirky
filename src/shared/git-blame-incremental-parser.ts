import type { GitBlameCommit } from './git-blame-types'

const RECORD_HEADER = /^([0-9a-f]{40}|[0-9a-f]{64}) \d+ (\d+) (\d+)$/

type ParsedBlame = { commits: GitBlameCommit[]; ranges: number[] }
type BlameRange = [start: number, count: number, commitIndex: number]

/** Parse `git blame --incremental`; commit headers appear only on a commit's first record. */
export function parseGitBlameIncremental(output: string): ParsedBlame {
  const commits: GitBlameCommit[] = []
  const commitIndexByOid = new Map<string, number>()
  const records: BlameRange[] = []
  let pending: BlameRange | undefined

  for (const line of output.split('\n')) {
    if (!pending) {
      const header = RECORD_HEADER.exec(line)
      if (!header) {
        continue
      }
      const [, oid, start, count] = header
      let index = commitIndexByOid.get(oid)
      if (index === undefined) {
        index = commits.length
        commitIndexByOid.set(oid, index)
        commits.push({ oid, author: '', authorEmail: '', authorTime: 0, summary: '' })
      }
      pending = [Number(start), Number(count), index]
      continue
    }
    const current = commits[pending[2]]
    const space = line.indexOf(' ')
    const key = space === -1 ? line : line.slice(0, space)
    const value = space === -1 ? '' : line.slice(space + 1)
    if (key === 'author') {
      current.author = value
    } else if (key === 'author-mail') {
      current.authorEmail = value.replace(/^<|>$/g, '')
    } else if (key === 'author-time') {
      current.authorTime = Number(value) * 1000
    } else if (key === 'summary') {
      current.summary = value
    } else if (key === 'filename') {
      records.push(pending)
      pending = undefined
    }
  }

  records.sort((a, b) => a[0] - b[0])
  return { commits, ranges: records.flat() }
}
