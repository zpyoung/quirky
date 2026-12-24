import type { AvatarWorktreeRemovalCandidate } from '../../src/shared/avatar/avatar-worktree-removal'

export const CLEANUP_REQUEST =
  "Also remove the finished Runewright worktrees, all the ones that are merged and hold nothing I'd lose."
export const CLEANUP_SUMMARY = 'Remove these 23 merged worktrees from Quirky and git'
export const CLEANUP_REPO = 'e30a1185-d479-4565-bd12-82c1ef8edb7d'
const ROOT = '/Users/zpyoung/.workday-copy/home/quirky/workspaces/workday-runewright'

export const CLEANUP_REMOVED_NAMES = [
  'boss-wave-finish',
  'chore-rate-limit',
  'chore-webhook-signature',
  'docs-config-loading',
  'docs-link-preview',
  'docs-modal-focus',
  'docs-rate-limit',
  'docs-session-timeout',
  'feat-log-rotation',
  'feat-login-redirect',
  'feat-token-refresh',
  'feat-undo-delete',
  'fix-session-timeout',
  'refactor-env-validation',
  'refactor-markdown-tables',
  'refactor-sort-order',
  'refactor-version-check',
  'spike-markdown-tables',
  'wave-balance-check',
  'wrk-22-clear-out-the-screenshots-and',
  'wrk-28-best-wave-title',
  'wrk-29-sell-button-amount',
  'wrk17-sim/base'
]

type CleanupRow = { name: string; displayName?: string; ignored?: string; held?: boolean }

const KEPT: CleanupRow[] = [
  {
    name: 'crucible-tower',
    displayName: 'zpyoung/crucible-tower',
    ignored: 'packages/web/test-results/'
  },
  { name: 'run-time', displayName: 'zpyoung/run-time', ignored: 'packages/web/test-results/' },
  { name: 'share-layouts-lead', ignored: '.memsearch/' },
  { name: 'wrk-30-why-didnt-you-fire', held: true },
  { name: 'wrk-31-daily-challenge', held: true, ignored: 'packages/web/test-results/' },
  { name: 'wrk-32-why-did-i-lose', held: true, ignored: 'packages/web/test-results/' },
  { name: 'wrk-33-copy-my-daily-challenge-score', held: true },
  { name: 'wrk-34-enemies-without-colour', held: true, ignored: 'packages/web/test-results/' }
]

export const CLEANUP_CANDIDATES: AvatarWorktreeRemovalCandidate[] = [
  ...CLEANUP_REMOVED_NAMES.map((name): CleanupRow => ({ name })),
  ...KEPT
].map((row) => ({
  worktreeId: `${CLEANUP_REPO}::${ROOT}/${row.name}`,
  repoId: CLEANUP_REPO,
  repoName: 'workday-runewright',
  displayName: row.displayName
    ? row.displayName
    : row.name === 'wrk17-sim/base'
      ? 'workday-runewright'
      : row.name,
  branch: row.name,
  path: `${ROOT}/${row.name}`,
  executionHostId: 'local',
  removalSafetyChecked: true,
  fingerprint: `${row.name}|merged|clean`,
  blockers: [...(row.held ? ['avatar-held'] : []), ...(row.ignored ? ['ignored-files'] : [])],
  localContext: { diffCommentCount: 0 },
  git: {
    clean: true,
    checkedAt: 100,
    merge: { headInDefaultBranch: true },
    atRiskLocalFiles: {
      count: row.ignored ? 1 : 0,
      paths: row.ignored ? [row.ignored] : [],
      complete: true
    }
  }
}))
