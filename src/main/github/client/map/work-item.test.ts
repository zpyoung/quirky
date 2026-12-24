import { describe, expect, it } from 'vitest'
import { mapIssueWorkItem, mapPullRequestWorkItem } from './work-item'

const issue = {
  number: 5,
  title: 't',
  state: 'open',
  html_url: 'https://github.example.com/o/r/issues/5'
}

describe('mapIssueWorkItem', () => {
  it('records the GHES API host that read the issue', () => {
    expect(
      mapIssueWorkItem(issue, { host: 'git.example.com', owner: 'o', repo: 'r' }).apiHost
    ).toBe('git.example.com')
  })

  it('leaves dotcom and host-less reads addressed by their URL', () => {
    expect(mapIssueWorkItem(issue, { host: 'github.com', owner: 'o', repo: 'r' }).apiHost).toBe(
      undefined
    )
    expect(mapIssueWorkItem(issue, { owner: 'o', repo: 'r' }).apiHost).toBe(undefined)
  })
})

describe('mapPullRequestWorkItem merge time', () => {
  it('carries mergedAt from GraphQL and REST rows, and none for an open PR', () => {
    expect(
      mapPullRequestWorkItem({
        number: 28,
        title: 'pando add --open',
        state: 'MERGED',
        mergedAt: '2026-12-23T15:11:40Z'
      })
    ).toMatchObject({ state: 'merged', mergedAt: '2026-12-23T15:11:40Z' })
    expect(
      mapPullRequestWorkItem({ number: 28, state: 'closed', merged_at: '2026-12-23T15:11:40Z' })
    ).toMatchObject({ state: 'merged', mergedAt: '2026-12-23T15:11:40Z' })
    expect(
      mapPullRequestWorkItem({ number: 23, state: 'OPEN', mergedAt: null }).mergedAt
    ).toBeUndefined()
  })
})
