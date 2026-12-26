// Which proposals of one delegation don't fit together, or no longer fit the workspace. Read from
// the trees alone: nothing here writes to a workspace.

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DelegatedProposal } from '../../../shared/delegation/delegated-task'
import { readTreeFile, type TreeFile } from '../../fork-loops/loop-checkpoint-tree'
import { runCheckpointGit } from '../checkpoints/git-checkpoint-env'
import { changedPaths } from './delegated-copies'

type NamedProposal = { title: string; proposal: DelegatedProposal }

const LISTED = 20

function listed(paths: readonly string[]): string {
  const more = paths.length - LISTED
  return `${paths.slice(0, LISTED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}

const isText = (file: TreeFile): file is Extract<TreeFile, { kind: 'file' }> =>
  file.kind === 'file' && !file.bytes.includes(0)

const isSame = (one: TreeFile, other: TreeFile): boolean =>
  one.kind === 'file' && other.kind === 'file'
    ? one.bytes.equals(other.bytes) && one.executable === other.executable
    : one.kind === other.kind && one.kind === 'missing'

async function merges(
  workspace: string,
  versions: { base: TreeFile; one: TreeFile; other: TreeFile }
): Promise<boolean> {
  const { base, one, other } = versions
  if (isSame(one, other)) {
    return true
  }
  if (!isText(one) || !isText(other) || (base.kind !== 'missing' && !isText(base))) {
    return false
  }
  const scratch = await mkdtemp(join(tmpdir(), 'quirky-delegated-merge-'))
  try {
    const file = async (name: string, bytes: Buffer): Promise<string> => {
      await writeFile(join(scratch, name), bytes)
      return join(scratch, name)
    }
    const { exitCode } = await runCheckpointGit(
      { cwd: workspace, timeoutMs: 30_000 },
      [
        'merge-file',
        '--quiet',
        '--stdout',
        await file('one', one.bytes),
        await file('base', isText(base) ? base.bytes : Buffer.alloc(0)),
        await file('other', other.bytes)
      ],
      { allowNonZeroExit: true }
    )
    return exitCode === 0
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

async function pairConflicts(
  workspace: string,
  one: NamedProposal,
  other: NamedProposal
): Promise<string[]> {
  const shared = one.proposal.files.filter((path) => other.proposal.files.includes(path))
  const apart: string[] = []
  for (const path of shared) {
    const [base, first, second] = await Promise.all(
      [one.proposal.base, one.proposal.tree, other.proposal.tree].map((tree) =>
        readTreeFile(workspace, tree, path)
      )
    )
    if (!base || !first || !second) {
      continue
    }
    if (!(await merges(workspace, { base, one: first, other: second }))) {
      apart.push(path)
    }
  }
  const together = shared.filter((path) => !apart.includes(path))
  const names = `“${one.title}” and “${other.title}”`
  return [
    ...(apart.length > 0
      ? [
          `${names} change ${listed(apart)} in ways that don’t fit together. Choose, or combine them.`
        ]
      : []),
    ...(together.length > 0
      ? [`${names} both change ${listed(together)}. Git can merge them, but check the result.`]
      : [])
  ]
}

/** What the lead must settle before it uses any of `proposals`; `now` is the workspace's tree. */
export async function proposalConflicts(
  workspace: string,
  proposals: readonly NamedProposal[],
  now: string
): Promise<string[]> {
  const changed = proposals.filter(({ proposal }) => proposal.files.length > 0)
  const conflicts: string[] = []
  for (const [index, one] of changed.entries()) {
    for (const other of changed.slice(index + 1)) {
      conflicts.push(...(await pairConflicts(workspace, one, other)))
    }
    const since = new Set(await changedPaths(workspace, one.proposal.base, now))
    const moved = one.proposal.files.filter((path) => since.has(path))
    if (moved.length > 0) {
      conflicts.push(
        `The workspace changed ${listed(moved)} after “${one.title}” took its copy, so its patch may not apply.`
      )
    }
  }
  return conflicts
}
