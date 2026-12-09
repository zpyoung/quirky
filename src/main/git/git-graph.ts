import { randomUUID } from 'node:crypto'
import type { GitGraphPage } from '../../shared/git-graph-types'
import {
  GIT_HISTORY_COMMIT_FORMAT,
  gitHistoryRefFromFullName,
  parseGitHistoryLog
} from '../../shared/git-history-log-parser'
import type { GitHistoryItemRef } from '../../shared/git-history-types'
import { gitOptionsForWorktree, type GitRuntimeOptions } from './git-runtime-options'
import { readGitScmHead } from './git-scm-head'
import { gitExecFileAsync } from './runner'

const PAGE_SIZE = 80
const SNAPSHOT_COMMIT_LIMIT = 24_000
const SNAPSHOT_LIMIT = 8
const SNAPSHOT_IDLE_MS = 5 * 60_000
const namespaces = ['refs/heads', 'refs/remotes', 'refs/tags']

type GraphSnapshot = {
  cwd: string
  ref?: string
  wslDistro?: string
  commits: string[]
  refs: GitHistoryItemRef[]
  refsByCommit: Map<string, GitHistoryItemRef[]>
  currentRef?: GitHistoryItemRef
  touchedAt: number
}

const snapshots = new Map<string, GraphSnapshot>()

function rememberSnapshot(id: string, snapshot: GraphSnapshot): void {
  snapshots.delete(id)
  snapshot.touchedAt = Date.now()
  snapshots.set(id, snapshot)
  if (snapshots.size > SNAPSHOT_LIMIT) {
    const oldest = snapshots.keys().next().value
    if (oldest !== undefined) {
      snapshots.delete(oldest)
    }
  }
}

export async function getGitGraphPage(
  cwd: string,
  request: { ref?: string; cursor?: string },
  options: GitRuntimeOptions = {}
): Promise<GitGraphPage> {
  const [cursorId, position] = request.cursor?.split(':') ?? []
  const offset = Number(position)
  if (request.cursor) {
    const cached = cursorId ? snapshots.get(cursorId) : undefined
    if (
      !cursorId ||
      !cached ||
      cached.cwd !== cwd ||
      cached.ref !== request.ref ||
      cached.wslDistro !== options.wslDistro ||
      Date.now() - cached.touchedAt >= SNAPSHOT_IDLE_MS ||
      !Number.isSafeInteger(offset) ||
      offset < PAGE_SIZE ||
      offset % PAGE_SIZE !== 0 ||
      offset >= Math.min(cached.commits.length, SNAPSHOT_COMMIT_LIMIT)
    ) {
      throw new Error('This Git Graph snapshot expired. Refresh Git Graph to continue.')
    }
    rememberSnapshot(cursorId, cached)
    return readPage(cached, cursorId, offset, options)
  }

  const snapshot = await captureSnapshot(cwd, request.ref, options)
  const id = randomUUID()
  const page = await readPage(snapshot, id, 0, options)
  if (page.nextCursor) {
    rememberSnapshot(id, snapshot)
  }
  return page
}

async function captureSnapshot(
  cwd: string,
  selectedRef: string | undefined,
  options: GitRuntimeOptions
): Promise<GraphSnapshot> {
  const exec = gitOptionsForWorktree(cwd, options)
  const [{ stdout: rawRefs }, head] = await Promise.all([
    gitExecFileAsync(
      [
        'for-each-ref',
        '--format=%(refname)%09%(objectname)%09%(objecttype)%09%(*objectname)%09%(*objecttype)%09%(symref)',
        ...namespaces
      ],
      exec
    ),
    readGitScmHead(cwd, options)
  ])

  const refs: GitHistoryItemRef[] = []
  const refsByCommit = new Map<string, GitHistoryItemRef[]>()
  for (const line of rawRefs.split('\n')) {
    const [name, oid, kind, peeled, peeledKind, symbolic] = line.split('\t')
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
  }
  const currentRef = head.oid
    ? gitHistoryRefFromFullName(head.ref, head.oid.slice(0, 7), head.oid)
    : undefined
  const selected = selectedRef ? refs.find((ref) => ref.id === selectedRef) : undefined
  if (selectedRef && !selected) {
    throw new Error('This ref no longer points to a commit. Choose another ref or refresh.')
  }
  const tips = selected?.revision ? new Set([selected.revision]) : new Set(refsByCommit.keys())
  if (!selected && head.oid) {
    tips.add(head.oid)
  }
  const commits =
    tips.size > 0
      ? (
          await gitExecFileAsync(
            ['rev-list', '--topo-order', `--max-count=${SNAPSHOT_COMMIT_LIMIT + 1}`, '--stdin'],
            { ...exec, stdin: [...tips].join('\n') + '\n' }
          )
        ).stdout
          .trimEnd()
          .split('\n')
      : []
  return {
    cwd,
    ref: selectedRef,
    wslDistro: options.wslDistro,
    commits,
    refs,
    refsByCommit,
    currentRef,
    touchedAt: 0
  }
}
async function readPage(
  snapshot: GraphSnapshot,
  id: string,
  offset: number,
  options: GitRuntimeOptions
): Promise<GitGraphPage> {
  const { cwd, commits, refs, refsByCommit, currentRef } = snapshot
  const nextOffset = Math.min(offset + PAGE_SIZE, SNAPSHOT_COMMIT_LIMIT)
  const oids = commits.slice(offset, nextOffset)
  if (oids.length === 0) {
    return { items: [], refs, currentRef, nextCursor: null }
  }
  // No graph walk: hydrate only these OIDs in the order captured by rev-list.
  const { stdout } = await gitExecFileAsync(
    [
      'log',
      '--no-show-signature',
      '--no-color',
      '--encoding=UTF-8',
      `--format=${GIT_HISTORY_COMMIT_FORMAT.replace('%B', '%s')}`,
      '-z',
      '--no-walk=unsorted',
      '--no-decorate',
      ...oids,
      '--'
    ],
    gitOptionsForWorktree(cwd, options)
  )
  const items = parseGitHistoryLog(stdout)
  for (const item of items) {
    item.references = refsByCommit.get(item.id)
  }
  const hasMore = nextOffset < Math.min(commits.length, SNAPSHOT_COMMIT_LIMIT)
  return {
    items,
    refs: offset === 0 ? refs : undefined,
    currentRef,
    nextCursor: hasMore ? `${id}:${nextOffset}` : null,
    truncated: !hasMore && commits.length > SNAPSHOT_COMMIT_LIMIT
  }
}
