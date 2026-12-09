import { describe, expect, it } from 'vitest'
import { mapIssueWorkItem } from './work-item'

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
