import { describe, expect, it } from 'vitest'
import { issueWorktreeName } from '../../../../shared/issues/issue-ids'
import {
  buildIssueStartPrompt,
  issueStartWorkModes,
  suggestedIssueWorktreeName
} from './issue-start-work'

const issue = {
  id: 'QRK-38',
  title: 'Evaluate whether focused handoffs open transcript refs',
  description: 'Handoffs should link to the transcript.',
  location: { path: 'src/main/handoff.ts', line: 12 }
}

describe('buildIssueStartPrompt', () => {
  it('carries the id, title, description, location, comments and the PR instruction', () => {
    const prompt = buildIssueStartPrompt(issue, [
      { type: 'comment', body: 'Seen again on mobile.' },
      { type: 'status', body: undefined }
    ])
    expect(prompt).toContain('QRK-38')
    expect(prompt).toContain(issue.title)
    expect(prompt).toContain(issue.description)
    expect(prompt).toContain('src/main/handoff.ts:12')
    expect(prompt).toContain('Seen again on mobile.')
    expect(prompt).toContain('When you open a PR, put QRK-38 in its title or branch name.')
  })
})

describe('issueStartWorkModes', () => {
  it('offers a new worktree only for git projects', () => {
    expect(issueStartWorkModes('project:git:abc')).toEqual(['new-worktree', 'existing-session'])
    expect(issueStartWorkModes('folder:notes')).toEqual(['existing-session'])
  })
})

describe('suggestedIssueWorktreeName', () => {
  it('comes from issueWorktreeName', () => {
    expect(suggestedIssueWorktreeName(issue)).toBe(issueWorktreeName(issue.id, issue.title))
  })
})
