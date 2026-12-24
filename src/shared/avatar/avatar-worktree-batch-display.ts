import type { AvatarWorktreeRemovalCandidate } from './avatar-worktree-removal'

type KeptWorktree = { worktree: string; reason?: string }

/** Names the approved checkouts and what stays, with host-checked safety before either list; a name that doesn't identify its checkout carries the path. */
export function avatarWorktreeBatchDisplay(
  hostId: string,
  candidates: readonly AvatarWorktreeRemovalCandidate[],
  removals: readonly AvatarWorktreeRemovalCandidate[],
  kept: readonly KeptWorktree[]
): string[] {
  const labels = candidates.map(
    (candidate) => `${candidate.repoName} / ${candidate.displayName || candidate.branch}`
  )
  const names = new Map(
    candidates.map((candidate, index) => {
      const label = labels[index] ?? candidate.path
      const name = candidate.displayName || candidate.branch
      const ambiguous =
        !name ||
        name === candidate.repoName ||
        labels.some((other, otherIndex) => otherIndex !== index && other === label)
      return [candidate.worktreeId, ambiguous ? `${label} (${candidate.path})` : label]
    })
  )
  return [
    'Checked as merged, with no unsaved or unique local files at risk.',
    'Each is checked again before removal. Changed or unsafe worktrees stay and are reported.',
    'Ignored build output and logs are deleted without being listed.',
    `Keeping ${kept.length} ${kept.length === 1 ? 'worktree' : 'worktrees'}${kept.length === 0 ? '.' : ' (nothing inside them will be deleted).'}`,
    `Host: ${hostId}`,
    ...(kept.length === 0
      ? []
      : [
          '',
          'Keeping these worktrees and why:',
          ...kept.map((row) => `- ${names.get(row.worktree) ?? row.worktree}\n  ${row.reason}`)
        ]),
    '',
    'Remove only these worktrees:',
    ...removals.map((candidate) => `- ${names.get(candidate.worktreeId) ?? candidate.path}`)
  ]
}
