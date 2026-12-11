import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JiraSite } from '../../shared/jira-types'
import { addIssueComment, createIssue, updateIssue } from './jira-issue-mutations'
import { adfToMarkdownText } from './adf-markdown'
import { markdownToAdf } from './markdown-adf'

const { request, clients } = vi.hoisted(() => ({ request: vi.fn(), clients: vi.fn() }))
vi.mock('./client', () => ({ getClients: clients, clearToken: vi.fn(), isAuthError: () => false }))
vi.mock('./authenticated-request', () => ({
  apiBasePath: (site: JiraSite) => (site.authType === 'server' ? '/rest/api/2' : '/rest/api/3'),
  jiraRequest: request
}))
const site: JiraSite = {
  id: 'jira',
  siteUrl: 'https://example.atlassian.net',
  email: '',
  displayName: 'Jira',
  accountId: 'ada',
  authType: 'cloud'
}
const body = 'first\nsecond\n\n**third**'
const expectedAdf = {
  type: 'doc',
  version: 1,
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'first' },
        { type: 'hardBreak' },
        { type: 'text', text: 'second' }
      ]
    },
    { type: 'paragraph', content: [{ type: 'text', text: 'third', marks: [{ type: 'strong' }] }] }
  ]
}

beforeEach(() => {
  clients.mockReturnValue([{ site, authorization: 'fixture' }])
  request.mockReset().mockResolvedValue({ id: '123', key: 'EX-1' })
})

async function writeAllBodies(): Promise<unknown[]> {
  await createIssue({
    title: 'Example',
    projectId: '10',
    issueTypeId: '20',
    description: body,
    customFields: { customfield_1: body, customfield_2: '**Plain text field**' },
    textareaFieldKeys: ['customfield_1']
  })
  await updateIssue('EX-1', { transitionId: '30', transitionComment: body })
  await addIssueComment('EX-1', body)
  return request.mock.calls.map(([_client, _path, options]) => JSON.parse(options.body))
}

describe('Jira document publication', () => {
  it('stores Markdown and tight line breaks through every Cloud write entry point', async () => {
    expect(await writeAllBodies()).toEqual([
      {
        fields: {
          project: { id: '10' },
          issuetype: { id: '20' },
          summary: 'Example',
          description: expectedAdf,
          customfield_1: expectedAdf,
          customfield_2: '**Plain text field**'
        }
      },
      { transition: { id: '30' }, update: { comment: [{ add: { body: expectedAdf } }] } },
      { body: expectedAdf }
    ])
    expect(adfToMarkdownText(expectedAdf)).toBe('first\nsecond\n\n**third**')
  })

  it('keeps Server/DC wiki strings unchanged through the same writes', async () => {
    clients.mockReturnValue([{ site: { ...site, authType: 'server' }, authorization: 'fixture' }])
    expect(await writeAllBodies()).toEqual([
      {
        fields: {
          project: { id: '10' },
          issuetype: { id: '20' },
          summary: 'Example',
          description: body,
          customfield_1: body,
          customfield_2: '**Plain text field**'
        }
      },
      { transition: { id: '30' }, update: { comment: [{ add: { body } }] } },
      { body }
    ])
  })
})

describe('Jira Markdown to ADF', () => {
  it('keeps formatting, links, code, lists and tables in the stored document', async () => {
    const adf = await markdownToAdf(
      '# Title\n\n- a [site](https://example.com)\n- `code`\n\n| h1 | h2 |\n| --- | --- |\n| 1 | 2 |\n\n```ts\nlet x = 1\n```\n\n[bad](javascript:alert(1))'
    )
    const text = JSON.stringify(adf)
    expect(text).toContain('"type":"heading"')
    expect(text).toContain('"type":"bulletList"')
    expect(text).toContain('"type":"link","attrs":{"href":"https://example.com"}')
    expect(text).toContain('"type":"codeBlock","attrs":{"language":"ts"}')
    expect(text).not.toContain('javascript:alert(1)"}')
    expect(adfToMarkdownText(adf)).toContain('| h1 | h2 |\n| --- | --- |\n| 1 | 2 |')
  })

  it('round-trips literal entities, bare emails, and URLs at CJK prose boundaries', async () => {
    const source = '\\&#X41; contact@example.com **「重要」**です https://example.com。次'
    const doc = await markdownToAdf(source)
    const markdown = adfToMarkdownText(doc)
    expect(markdown).toBe(
      '\\&#X41; [contact@example.com](mailto:contact@example.com) **「重要」**です [https://example.com](https://example.com)。次'
    )
    expect(adfToMarkdownText(await markdownToAdf(markdown))).toBe(markdown)
  })

  it('preserves literal entity spelling across adjacent text nodes and entity-like link targets', async () => {
    const href = 'https://example.com/?q=&#X41;'
    const markdown = adfToMarkdownText({
      type: 'paragraph',
      content: [
        { type: 'text', text: '&am' },
        { type: 'text', text: 'p; contact_' },
        { type: 'text', text: 'name@example.com。 [see] ' },
        { type: 'text', text: 'link', marks: [{ type: 'link', attrs: { href } }] }
      ]
    })
    expect(markdown).toBe(
      '\\&amp; [contact\\_name@example.com](mailto:contact_name@example.com)。 [see] [link](https://example.com/?q=&amp;#X41;)'
    )
    expect(await markdownToAdf(markdown)).toMatchObject({
      content: [
        {
          content: expect.arrayContaining([
            { type: 'text', text: 'link', marks: [{ type: 'link', attrs: { href } }] }
          ])
        }
      ]
    })
  })
})
