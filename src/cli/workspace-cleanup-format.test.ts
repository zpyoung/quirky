import { describe, expect, it } from 'vitest'
import type {
  WorkspaceCleanupProgress,
  WorkspaceCleanupReport
} from '../shared/workspace-cleanup-run'
import { formatWorkspaceCleanupReport } from './workspace-cleanup-format'

const progress: WorkspaceCleanupProgress = {
  generation: 'a'.repeat(64),
  completedAt: 0,
  initialChecks: 32,
  rechecks: 32,
  deferred: 3,
  oversized: 0,
  cycleComplete: false
}

function report(overrides: Partial<WorkspaceCleanupReport> = {}): WorkspaceCleanupReport {
  return { runs: [], running: false, nextRunAt: null, ...overrides }
}

describe('formatWorkspaceCleanupReport progress', () => {
  it('shows the last page and that the next run resumes, without the generation identity', () => {
    const output = formatWorkspaceCleanupReport(report({ progress }))
    expect(output).toContain(
      'Last completed page: 32 Git checks, 32 rechecks, 3 deferred. The next run resumes with the remaining workspaces.'
    )
    expect(output).not.toContain(progress.generation)
  })

  it('reports a finished cycle and the held oversized groups', () => {
    const output = formatWorkspaceCleanupReport(
      report({ progress: { ...progress, deferred: 5, oversized: 5, cycleComplete: true } })
    )
    expect(output).toContain(
      '5 deferred (5 in groups too large for one page). Scan cycle complete.'
    )
    expect(output).not.toContain('resumes')
  })

  it('prints no progress for an owner that reports none', () => {
    expect(formatWorkspaceCleanupReport(report())).not.toContain('Last completed page')
  })
})
