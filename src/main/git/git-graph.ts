import { createHash } from 'node:crypto'
import type { GitGraphPage } from '../../shared/git-graph-types'
import {
  GIT_HISTORY_COMMIT_FORMAT,
  gitHistoryRefFromFullName,
  parseGitHistoryLog
} from '../../shared/git-history-log-parser'
import type { GitHistoryItemRef } from '../../shared/git-history-types'
import { gitOptionsForWorktree, type GitRuntimeOptions } from './git-runtime-options'
import { gitExecFileAsync } from './runner'

const PAGE_SIZE = 80
const namespaces = ['refs/heads', 'refs/remotes', 'refs/tags']

export async function readGitGraphHead(cwd: string, options: GitRuntimeOptions): Promise<string> {
  try {
    const result = await gitExecFileAsync(
      ['rev-parse', '--verify', '--quiet', 'HEAD'],
      gitOptionsForWorktree(cwd, options)
    )
    return result.stdout.trim()
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 1) {
      return ''
    }
    throw error
  }
}

export async function getGitGraphPage(
  cwd: string,
  request: { ref?: string; cursor?: string },
  options: GitRuntimeOptions = {}
): Promise<GitGraphPage> {
  const exec = gitOptionsForWorktree(cwd, options)
  const [{ stdout: rawRefs }, head] = await Promise.all([
    gitExecFileAsync(
      [
        'for-each-ref',
        '--format=%(refname)%09%(objectname)%09%(objecttype)%09%(*objectname)%09%(*objecttype)%09%(symref)%09%(HEAD)',
        ...namespaces
      ],
      exec
    ),
    readGitGraphHead(cwd, options)
  ])
  const snapshot = createHash('sha256')
    .update(cwd)
    .update('\0')
    .update(request.ref ?? '')
    .update('\0')
    .update(head)
    .update('\0')
    .update(rawRefs)
    .digest('hex')
  const [previousSnapshot, offset] = request.cursor?.split(':') ?? []
  const skip = offset === undefined ? 0 : Number(offset)
  if (
    request.cursor &&
    (snapshot !== previousSnapshot || !Number.isSafeInteger(skip) || skip < 1 || skip > 1_000_000)
  ) {
    throw new Error('Repository history changed. Refresh Git Graph to continue.')
  }

  const refs: GitHistoryItemRef[] = []
  const refsByCommit = new Map<string, GitHistoryItemRef[]>()
  let currentRef: GitHistoryItemRef | undefined
  for (const line of rawRefs.split('\n')) {
    const [name, oid, kind, peeled, peeledKind, symbolic, current] = line.split('\t')
    const revision = kind === 'commit' ? oid : peeledKind === 'commit' ? peeled : undefined
    if (!name || !revision || symbolic) {
      continue
    }
    const ref = gitHistoryRefFromFullName(name, name, revision)
    const atCommit = refsByCommit.get(revision)
    if (atCommit) {
      atCommit.push(ref)
    } else {
      refsByCommit.set(revision, [ref])
    }
    refs.push(ref)
    if (current === '*') {
      currentRef = ref
    }
  }
  if (!currentRef && head) {
    currentRef = gitHistoryRefFromFullName(null, head.slice(0, 7), head)
  }
  const selected = request.ref ? refs.find((ref) => ref.id === request.ref) : undefined
  if (request.ref && !selected) {
    throw new Error('This ref no longer points to a commit. Choose another ref or refresh.')
  }
  const pageRefs = skip === 0 ? refs : undefined
  if (!head && refs.length === 0) {
    return { items: [], refs: pageRefs, currentRef, nextCursor: null }
  }

  // Walk only documented ref namespaces. Keep bodies out of page responses; details load on selection.
  const revisions = selected
    ? [selected.revision ?? selected.id]
    : ['--branches', '--remotes', '--tags', ...(head ? [head] : [])]
  const { stdout } = await gitExecFileAsync(
    [
      'log',
      '--no-show-signature',
      '--no-color',
      '--encoding=UTF-8',
      `--format=${GIT_HISTORY_COMMIT_FORMAT.replace('%B', '%s')}`,
      '-z',
      '--topo-order',
      '--no-decorate',
      `--max-count=${PAGE_SIZE + 1}`,
      `--skip=${skip}`,
      ...revisions,
      '--'
    ],
    exec
  )
  const items = parseGitHistoryLog(stdout)
  for (const item of items) {
    item.references = refsByCommit.get(item.id)
  }
  const hasMore = items.length > PAGE_SIZE
  if (hasMore) {
    items.pop()
  }
  return {
    items,
    refs: pageRefs,
    currentRef,
    nextCursor: hasMore ? `${snapshot}:${skip + PAGE_SIZE}` : null
  }
}
