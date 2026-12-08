import { describe, expect, it } from 'vitest'
import { inferPipelineIssueKind } from './pipeline-tracker-kind'

describe('inferPipelineIssueKind', () => {
  it('returns null when there is no tracker', () => {
    expect(inferPipelineIssueKind(null)).toBeNull()
    expect(inferPipelineIssueKind({})).toBeNull()
  })

  it('returns quirkyKind for quirky issues', () => {
    expect(inferPipelineIssueKind({ provider: 'quirky', quirkyKind: 'bug' })).toBe('bug')
    expect(inferPipelineIssueKind({ provider: 'quirky', quirkyKind: 'task' })).toBe('task')
    expect(inferPipelineIssueKind({ provider: 'quirky', quirkyKind: 'test_gap' })).toBe('test_gap')
    expect(inferPipelineIssueKind({ provider: 'quirky', quirkyKind: 'idea' })).toBe('idea')
    expect(inferPipelineIssueKind({ provider: 'quirky', quirkyKind: null })).toBe('task')
  })

  it('maps Jira Bug issueType to bug and all other Jira types to task', () => {
    expect(inferPipelineIssueKind({ provider: 'jira', issueType: 'Bug' })).toBe('bug')
    expect(inferPipelineIssueKind({ provider: 'jira', issueType: ' bug ' })).toBe('bug')
    expect(inferPipelineIssueKind({ provider: 'jira', issueType: 'Story' })).toBe('task')
    expect(inferPipelineIssueKind({ provider: 'jira', issueType: null })).toBe('task')
  })

  it('maps Linear, GitHub, and GitLab bug labels to bug and everything else to task', () => {
    for (const provider of ['linear', 'github', 'gitlab'] as const) {
      expect(inferPipelineIssueKind({ provider, labels: ['bug'] })).toBe('bug')
      expect(inferPipelineIssueKind({ provider, labels: ['frontend', 'Bug'] })).toBe('bug')
      expect(inferPipelineIssueKind({ provider, labels: ['BUG'] })).toBe('bug')
      expect(inferPipelineIssueKind({ provider, labels: ['bugfix', 'enhancement'] })).toBe('task')
      expect(inferPipelineIssueKind({ provider, labels: [] })).toBe('task')
    }
  })
})
