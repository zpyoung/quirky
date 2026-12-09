import { describe, expect, it } from 'vitest'
import type { JiraIssue, JiraSite } from './jira-types'
import { getMatchingJiraSites, isResolvedJiraIssueMatch, parseJiraIssueUrl } from './jira-issue-url'

function site(id: string, siteUrl: string): JiraSite {
  return { id, siteUrl, email: `${id}@example.com`, displayName: id, accountId: id }
}

function issue(overrides: Partial<JiraIssue> = {}): JiraIssue {
  return {
    id: '100',
    key: 'QUIRKY-123',
    siteId: 'cloud',
    title: 'Link Jira',
    url: 'https://company.atlassian.net/browse/QUIRKY-123',
    project: { id: '10', key: 'QUIRKY', name: 'Quirky' },
    issueType: { id: '1', name: 'Task' },
    status: { id: '1', name: 'Open', categoryKey: 'new', categoryName: 'To Do' },
    labels: [],
    updatedAt: '2026-07-27T00:00:00.000Z',
    createdAt: '2026-07-27T00:00:00.000Z',
    ...overrides
  }
}

describe('parseJiraIssueUrl', () => {
  it.each([
    [
      'https://company.atlassian.net/browse/quirky-123?focusedCommentId=1#comment',
      { issueKey: 'QUIRKY-123', origin: 'https://company.atlassian.net', sitePath: '' }
    ],
    [
      'http://jira.company.com:8080/jira/browse/TEAM_CORE-42',
      {
        issueKey: 'TEAM_CORE-42',
        origin: 'http://jira.company.com:8080',
        sitePath: '/jira'
      }
    ],
    [
      ' HTTPS://JIRA.COMPANY.COM/jira/BROWSE/Team9-7?foo=bar#details ',
      {
        issueKey: 'TEAM9-7',
        origin: 'https://jira.company.com',
        sitePath: '/jira'
      }
    ]
  ])('parses %s', (value, expected) => {
    expect(parseJiraIssueUrl(value)).toEqual(expected)
  })

  it.each([
    'QUIRKY-123',
    '/browse/QUIRKY-123',
    'ftp://jira.example.com/browse/QUIRKY-123',
    'https://user:secret@jira.example.com/browse/QUIRKY-123',
    'https://jira.example.com/browse/123',
    'https://jira.example.com/browse/-123',
    'https://jira.example.com/browse/QUIRKY_123',
    'https://jira.example.com/browse/QUIRKY-X',
    'https://jira.example.com/browse/QUIRKY-123/extra'
  ])('rejects %s', (value) => {
    expect(parseJiraIssueUrl(value)).toBeNull()
  })
})

describe('Jira site and issue matching', () => {
  it('matches the complete origin and base path while retaining duplicate accounts', () => {
    const parsed = parseJiraIssueUrl('https://jira.company.com:8443/jira/browse/QUIRKY-123')!
    const matches = getMatchingJiraSites(parsed, [
      site('a', 'https://jira.company.com:8443/jira'),
      site('b', 'https://jira.company.com:8443/jira/'),
      site('lookalike', 'https://jira.company.com:8443/jira2'),
      site('port', 'https://jira.company.com/jira'),
      site('query', 'https://jira.company.com:8443/jira?account=a')
    ])
    expect(matches.map((candidate) => candidate.id)).toEqual(['a', 'b'])
  })

  it('requires the key, site id, and canonical URL site to agree', () => {
    const parsed = parseJiraIssueUrl('https://company.atlassian.net/browse/QUIRKY-123')!
    const connectedSite = site('cloud', 'https://company.atlassian.net')
    expect(isResolvedJiraIssueMatch(parsed, connectedSite, issue())).toBe(true)
    expect(isResolvedJiraIssueMatch(parsed, connectedSite, issue({ key: 'QUIRKY-124' }))).toBe(
      false
    )
    expect(isResolvedJiraIssueMatch(parsed, connectedSite, issue({ siteId: 'other' }))).toBe(false)
    expect(
      isResolvedJiraIssueMatch(
        parsed,
        connectedSite,
        issue({ url: 'https://other.atlassian.net/browse/QUIRKY-123' })
      )
    ).toBe(false)
  })
})

describe('Jira Cloud link shapes', () => {
  const cloud = 'https://acme.atlassian.net'
  const matchingSiteCount = (issueUrl: string, siteUrl: string): number => {
    const parsed = parseJiraIssueUrl(issueUrl)
    return parsed ? getMatchingJiraSites(parsed, [site('s', siteUrl)]).length : 0
  }

  it('reads trailing slashes and Cloud /jira/browse links', () => {
    expect(parseJiraIssueUrl(`${cloud}/browse/ENG-42/`)?.sitePath).toBe('')
    expect(matchingSiteCount(`${cloud}/jira/browse/ENG-42`, cloud)).toBe(1)
    const server = 'https://jira.example.com/jira/browse/ENG-1'
    expect(matchingSiteCount(server, 'https://jira.example.com/jira')).toBe(1)
    expect(matchingSiteCount(server, 'https://jira.example.com')).toBe(0)
  })

  it.each([
    [`${cloud}/jira/software/c/projects/ENG/boards/1?selectedIssue=eng-42`, cloud, ''],
    [`${cloud}/jira/software/c/projects/ENG/issues/ENG-42//`, cloud, ''],
    [`${cloud}/browse/ENG-42?selectedIssue=ENG-1`, cloud, ''],
    [
      'https://jira.example.com/jira/secure/RapidBoard.jspa?rapidView=3&selectedIssue=ENG-42',
      'https://jira.example.com',
      '/jira'
    ]
  ])('reads the issue from %s', (url, origin, sitePath) => {
    expect(parseJiraIssueUrl(url)).toEqual({ issueKey: 'ENG-42', origin, sitePath })
  })

  it.each([
    `${cloud}/jira/software/c/projects/ENG/boards/1`,
    `${cloud}/jira/software/c/projects/ENG/boards/1?selectedIssue=garbage`,
    `${cloud}/jira/software/c/projects/ENG/issues/ENG-42/extra`,
    'https://github.com/acme/app/pull/1?selectedIssue=ENG-42'
  ])('ignores %s', (url) => {
    expect(parseJiraIssueUrl(url)).toBeNull()
  })
})
