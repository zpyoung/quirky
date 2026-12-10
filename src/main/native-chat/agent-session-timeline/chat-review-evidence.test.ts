import { describe, expect, it } from 'vitest'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session-journal-types'
import { chatReviewEvidence } from './chat-review-evidence'

const GH = 'https://github.com/owner/repo/pull/42'
const GL = 'https://gitlab.com/group/project/-/merge_requests/7'
const call = (
  command: string,
  text: string,
  extra?: Partial<AgentJournalToolCallItem>
): AgentJournalToolCallItem => ({
  kind: 'tool-call',
  name: 'Bash',
  input: { command },
  state: 'completed',
  output: { head: text, byteLength: text.length, truncated: false, digest: 'unchanged' },
  ...extra
})

describe('chat review command evidence', () => {
  it('identifies both forge commands without treating their bodies as commands', () => {
    expect(
      chatReviewEvidence(call(`gh pr create --body "example glab mr create"`, `${GH}/files\n`))
        ?.opened
    ).toMatchObject([{ provider: 'github', url: GH, number: 42 }])
    expect(chatReviewEvidence(call('glab mr create --fill', GL))?.opened).toMatchObject([
      { provider: 'gitlab', url: GL, number: 7 }
    ])
  })

  it('keeps the review when a later check in the same command fails', () => {
    expect(
      chatReviewEvidence(
        call('gh pr create && gh pr checks --watch', `${GH}\nchecks failed`, { state: 'failed' })
      )?.opened[0]?.number
    ).toBe(42)
  })

  it.each([
    'printf "gh pr create"',
    'echo x # gh pr create',
    'cat <<EOF\n; gh pr create\nEOF',
    'gh pr create || gh pr view 42',
    'gh pr create; gh search prs --limit 1',
    `echo ${GH} && gh pr create`
  ])('does not claim a review from %s', (command) => {
    expect(chatReviewEvidence(call(command, GH))).toBeNull()
  })

  it('does not infer a review from truncated output', () => {
    const row = call('gh pr create', GH)
    expect(
      chatReviewEvidence({
        ...row,
        output: { head: GH, byteLength: 10_000, truncated: true, digest: 'shortened' }
      })
    ).toBeNull()
  })

  it('identifies branch and head from push output, not delta lines that made no update', () => {
    const output = [
      'To git@github.com:fork/repo.git',
      '   012abcd..abcdeff  origin/topic -> topic',
      '=\trefs/heads/other:refs/heads/other\t[up to date]',
      ' ! [rejected]  rejected -> rejected (non-fast-forward)',
      ' + 123abcd...faab931  another -> refs/heads/another (forced update)',
      '   012abcd..abcdeff  v1 -> refs/tags/v1'
    ].join('\n')
    expect(chatReviewEvidence(call('git push origin', output))?.pushes).toEqual([
      {
        branch: 'topic',
        headPrefix: 'abcdeff',
        remote: { host: 'github.com', owner: 'fork', repo: 'repo' }
      },
      {
        branch: 'another',
        headPrefix: 'faab931',
        remote: { host: 'github.com', owner: 'fork', repo: 'repo' }
      }
    ])
    expect(chatReviewEvidence(call('git push --dry-run origin', output))).toBeNull()
  })
})
