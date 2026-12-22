import { beforeEach, describe, expect, it } from 'vitest'
import {
  callMock,
  calledMethods,
  lastJson,
  listEnvironmentsMock,
  loggedJson,
  run,
  runtimeClientConstructorMock,
  stderr,
  stdout,
  useCli,
  worktree
} from './cli-main-fixture'
import { pairRuntimeEnvironment } from './index-test-harness'
import { okFixture } from './test-fixtures'
import { RuntimeClientError } from './runtime/types'
import { JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY } from '../shared/jira-agent-capability'
import { WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY } from '../shared/workspace-attachment-capabilities'
import {
  getWorkspaceReferenceIdentity,
  parseWorkspaceReferenceUrl
} from '../shared/workspace-reference-identity'

const site = {
  id: 'site-1',
  siteUrl: 'https://example.atlassian.net',
  email: 'test@example.com',
  displayName: 'Jira',
  accountId: 'user-1'
}
const otherSite = { ...site, id: 'other', siteUrl: 'https://other.example' }
const issue = {
  id: '1001',
  key: 'ENG-123',
  siteId: site.id,
  title: 'Fix login',
  url: `${site.siteUrl}/browse/ENG-123`,
  project: { id: '100', key: 'ENG', name: 'Engineering' },
  issueType: { id: '10001', name: 'Bug' },
  status: { id: '1', name: 'Open', categoryName: 'To Do', categoryKey: 'new' },
  labels: ['existing'],
  updatedAt: '2026-10-13',
  createdAt: '2026-10-12'
}
const transition = {
  id: '31',
  name: 'Start progress',
  to: { ...issue.status, name: 'In Progress' }
}

/** Answers every RPC by method, so a test names only the answers it changes. */
function answerByMethod(values: Record<string, unknown>): void {
  callMock.mockImplementation(async (method: string) => {
    if (!(method in values)) {
      // The reference commands write through methods whose result is never read.
      if (method === 'worktree.set' || method === 'folderWorkspace.update') {
        return okFixture(method, undefined)
      }
      throw new Error(`Unexpected RPC: ${method}`)
    }
    const value = values[method]
    if (value instanceof Error) {
      throw value
    }
    return okFixture(method, value)
  })
}

describe('Jira CLI', () => {
  useCli()
  beforeEach(() => {
    pairRuntimeEnvironment(listEnvironmentsMock, 'remote')
  })

  function responses(overrides: Record<string, unknown> = {}): void {
    answerByMethod({
      'status.get': { capabilities: [JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY] },
      'jira.status': { connected: true, viewer: null, sites: [site], selectedSiteId: site.id },
      'jira.getIssue': issue,
      'jira.listIssues': [],
      'jira.searchIssues': [],
      'jira.issueComments': [],
      'jira.listProjects': [issue.project],
      'jira.listIssueTypes': [issue.issueType],
      'jira.listCreateFields': [],
      'jira.listTransitions': [transition],
      'jira.listPriorities': [],
      'jira.listAssignableUsers': [],
      'jira.createIssue': {
        ok: true,
        id: '1002',
        key: 'ENG-124',
        url: `${site.siteUrl}/browse/ENG-124`
      },
      'jira.updateIssue': { ok: true },
      'jira.addIssueComment': { ok: true, id: 'comment-1' },
      ...overrides
    })
  }

  async function jira(args: string | string[], overrides: Record<string, unknown> = {}) {
    responses(overrides)
    const argv = typeof args === 'string' ? args.split(' ') : args
    await run(['jira', ...argv, '--json'], '/tmp/workspace')
  }

  const expectErrorCode = (code: string) => expect(lastJson()).toMatchObject({ error: { code } })
  const expectNotCalled = (method: string) =>
    expect(callMock).not.toHaveBeenCalledWith(method, expect.anything())
  const commentWrites = () => calledMethods().filter((method) => method === 'jira.addIssueComment')

  it('reads a URL on its exact saved site through a selected remote host', async () => {
    await jira(`issue ${site.siteUrl}/browse/eng-123 --environment remote`, {
      'jira.status': { sites: [site, otherSite] }
    })
    expect(runtimeClientConstructorMock).toHaveBeenCalledWith(undefined, 'remote')
    expect(callMock).toHaveBeenCalledWith('jira.getIssue', {
      key: 'ENG-123',
      siteId: site.id,
      strict: true
    })
    expect(lastJson()).toMatchObject({ ok: true, result: issue })
  })

  it('reports saved connections without claiming verified authentication', async () => {
    responses()
    await run('jira connection', '/tmp/workspace')
    expect(callMock).toHaveBeenCalledTimes(1)
    expect(stdout()).toContain('does not verify access')
  })

  it('rejects old hosts before any Jira read or write', async () => {
    await jira('comment add ENG-123 --body Ready', { 'status.get': { capabilities: [] } })
    expectErrorCode('incompatible_runtime')
    expect(callMock).toHaveBeenCalledTimes(1)
  })

  it('refuses ambiguous keys even when activeSiteId happens to name the first site', async () => {
    await jira('label set ENG-123 --label bug', {
      'jira.status': {
        sites: [site, { ...site, id: 'other' }],
        selectedSiteId: 'all',
        activeSiteId: site.id
      }
    })
    expectErrorCode('invalid_argument')
    expectNotCalled('jira.updateIssue')
  })

  it('honors explicit site selection without changing saved settings', async () => {
    await jira(`issue eng-123 --site ${site.id}`, {
      'jira.status': { sites: [site, { ...site, id: 'other' }], selectedSiteId: 'all' }
    })
    expect(callMock).toHaveBeenCalledWith('jira.getIssue', {
      key: 'ENG-123',
      siteId: site.id,
      strict: true
    })
    expectNotCalled('jira.selectSite')
  })

  it.each([
    'https://example.atlassian.net.evil.example/browse/ENG-123',
    'https://example.atlassian.net/other/browse/ENG-123'
  ])('rejects a different origin or context path: %s', async (input) => {
    await jira(['issue', input])
    expectErrorCode('invalid_argument')
    expectNotCalled('jira.getIssue')
  })

  it('rejects a different /jira context path on a self-hosted site', async () => {
    const serverSite = { ...site, siteUrl: 'https://jira.example.com' }
    await jira('issue https://jira.example.com/jira/browse/ENG-123', {
      'jira.status': {
        connected: true,
        viewer: null,
        sites: [serverSite],
        selectedSiteId: serverSite.id
      }
    })
    expectErrorCode('invalid_argument')
    expectNotCalled('jira.getIssue')
  })

  it('rejects a conflicting URL and --site', async () => {
    await jira(`issue ${site.siteUrl}/browse/ENG-123 --site other`, {
      'jira.status': { sites: [site, otherSite] }
    })
    expectErrorCode('invalid_argument')
  })

  it.each(['not-a-key', 'https://example.atlassian.net/projects/ENG'])(
    'rejects malformed issue targets before network access: %s',
    async (key) => {
      await jira(['issue', key])
      expect(callMock).not.toHaveBeenCalled()
      expectErrorCode('invalid_argument')
    }
  )

  it.each([null, { ...issue, siteId: 'other' }, { ...issue, key: 'ENG-99' }])(
    'does not claim a missing or wrong issue was read',
    async (result) => {
      await jira('issue ENG-123', { 'jira.getIssue': result })
      expectErrorCode('jira_issue_unavailable')
    }
  )

  it('preserves successful empty comment results', async () => {
    await jira('comment list ENG-123')
    expect(lastJson()).toMatchObject({ ok: true, result: [] })
    expect(console.error).not.toHaveBeenCalled()
  })

  it('reads built-in filters and custom JQL on one site', async () => {
    await jira('list --filter all --limit 8')
    expect(callMock).toHaveBeenCalledWith('jira.listIssues', {
      filter: 'all',
      limit: 8,
      siteId: site.id,
      strict: true
    })
    await jira(['search', 'project = ENG AND updated >= -30d', '--limit', '5'])
    expect(callMock).toHaveBeenCalledWith('jira.searchIssues', {
      jql: 'project = ENG AND updated >= -30d',
      limit: 5,
      siteId: site.id,
      strict: true
    })
  })

  it.each([
    ['list', '--filter', 'bad'],
    ['list', '--limit', '0'],
    ['search', ' ']
  ])('rejects invalid searches before access: %s', async (...args) => {
    await jira(args)
    expect(callMock).not.toHaveBeenCalled()
  })

  it('resolves a project key to its ID and preserves required custom create fields', async () => {
    await jira([
      ...'create --project eng --type 10001 --title'.split(' '),
      'Fix login',
      '--body',
      'Details\nnext line',
      '--fields-json',
      '{"reporter":"user-9","customfield_1":{"id":"option-1"}}',
      '--user-field',
      'reporter'
    ])
    expect(callMock).toHaveBeenCalledWith('jira.createIssue', {
      siteId: site.id,
      projectId: '100',
      issueTypeId: '10001',
      title: 'Fix login',
      description: 'Details\nnext line',
      customFields: { reporter: 'user-9', customfield_1: { id: 'option-1' } },
      userFieldKeys: ['reporter']
    })
    expect(lastJson()).toMatchObject({ ok: true, result: { key: 'ENG-124' } })
  })

  const createIssue = (project: string) =>
    `create --project ${project} --type 10001 --title Fix`.split(' ')

  it.each(['[]', '{bad}', '{"project":{"id":"other"}}'])(
    'rejects invalid or conflicting custom fields before writes: %s',
    async (fields) => {
      await jira([...createIssue('ENG'), '--fields-json', fields])
      expect(callMock).not.toHaveBeenCalled()
    }
  )

  it('rejects unknown projects without creating an issue', async () => {
    await jira(createIssue('UNKNOWN'))
    expectNotCalled('jira.createIssue')
  })

  it('writes comments and returns their ID', async () => {
    const body = 'Ready\nhttps://example.com/review/123'
    await jira(['comment', 'add', 'ENG-123', '--body', body])
    expect(callMock).toHaveBeenCalledWith('jira.addIssueComment', {
      key: issue.key,
      siteId: site.id,
      body
    })
    expect(lastJson()).toMatchObject({ result: { ok: true, id: 'comment-1' } })
  })

  it.each([
    ['--body', ' '],
    ['--body', 'a', '--body-file', 'b']
  ])('refuses unsafe comment input before access: %s', async (...flags) => {
    await jira(['comment', 'add', 'ENG-123', ...flags])
    expect(callMock).not.toHaveBeenCalled()
  })

  it.each([[], ['--to', 'In Progress', '--to-id', '31'], ['--to', ' '], ['--to-id', ' ']])(
    'requires exactly one nonblank transition selector before access: %s',
    async (...flags) => {
      await jira(['status', 'set', 'ENG-123', ...flags])
      expect(lastJson()).toMatchObject({
        error: {
          code: 'invalid_argument',
          message: 'Pass exactly one of --to <name> or --to-id <transitionId>.'
        }
      })
      expect(callMock).not.toHaveBeenCalled()
    }
  )

  const setInProgress = (key: string) => ['status', 'set', key, '--to', 'In Progress']

  it('resolves status names using transitions of this exact issue and site', async () => {
    await jira(setInProgress('eng-123'))
    expect(callMock).toHaveBeenCalledWith('jira.listTransitions', {
      key: issue.key,
      siteId: site.id,
      strict: true
    })
    expect(callMock).toHaveBeenCalledWith('jira.updateIssue', {
      key: issue.key,
      siteId: site.id,
      updates: { transitionId: '31' }
    })
  })

  it.each([{ transitions: [] }, { transitions: [transition, { ...transition, id: '32' }] }])(
    'refuses absent or ambiguous transitions',
    async ({ transitions }) => {
      await jira(setInProgress('ENG-123'), { 'jira.listTransitions': transitions })
      expectNotCalled('jira.updateIssue')
    }
  )

  it.each([
    ['assignee', 'set', '--to-id account-9', { assigneeAccountId: 'account-9' }],
    ['assignee', 'clear', '', { assigneeAccountId: null }],
    ['priority', 'set', '--to-id 2', { priorityId: '2' }],
    ['priority', 'clear', '', { priorityId: null }],
    ['label', 'set', '--label bug --label urgent', { labels: ['bug', 'urgent'] }],
    ['label', 'add', '--label bug', { labelOperations: { add: ['bug'] } }],
    ['label', 'rm', '--label bug', { labelOperations: { remove: ['bug'] } }]
  ])('maps %s %s to a site-pinned mutation', async (noun, verb, flags, updates) => {
    await jira([noun, verb, 'ENG-123', ...(flags ? flags.split(' ') : [])])
    expect(callMock).toHaveBeenCalledWith('jira.updateIssue', {
      key: issue.key,
      siteId: site.id,
      updates
    })
    expectNotCalled('jira.getIssue')
  })

  it('does not report rejected mutations as successful', async () => {
    await jira('label add ENG-123 --label bug', {
      'jira.updateIssue': { ok: false, error: 'Permission denied' }
    })
    expect(lastJson()).toMatchObject({
      error: { code: 'jira_write_failed', message: expect.stringContaining('Permission denied') }
    })
  })

  const unverified = (code: string) =>
    expect(lastJson()).toMatchObject({
      error: { code, message: expect.stringContaining('Verify in Jira before retrying') }
    })

  it('preserves uncertainty when the host returns a failed comment result', async () => {
    await jira('comment add ENG-123 --body Ready', {
      'jira.addIssueComment': { ok: false, error: 'Connection closed while reading the response' }
    })
    unverified('jira_write_failed')
    expect(commentWrites()).toHaveLength(1)
  })

  it('does not retry a timed-out write or claim it did not happen', async () => {
    await jira('comment add ENG-123 --body Ready', {
      'jira.addIssueComment': new RuntimeClientError('runtime_timeout', 'Timed out')
    })
    unverified('jira_write_unverified')
    expect(commentWrites()).toHaveLength(1)
  })
})

describe('Jira reference keys', () => {
  useCli()
  beforeEach(() => {
    pairRuntimeEnvironment(listEnvironmentsMock, 'remote')
    responses()
  })

  const attachment = { ...parseWorkspaceReferenceUrl(issue.url), title: issue.title }
  const reviewUrl = 'https://gitlab.com/acme/api/-/merge_requests/12'
  const review = parseWorkspaceReferenceUrl(reviewUrl)
  const workspace = { ...worktree('/tmp/api', 'api', 'repo'), kind: 'worktree', name: 'api' }
  const ADD = 'reference add eng-123 --worktree name:api'
  const CREATE = 'worktree create --name fix --repo id:repo --no-parent --reference eng-123 --json'

  function responses(overrides: Record<string, unknown> = {}): void {
    answerByMethod({
      'status.get': {
        capabilities: [
          JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY,
          WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY
        ]
      },
      'jira.status': { sites: [site], selectedSiteId: site.id },
      'jira.lookupIssueSummary': { ...issue, labels: [] },
      'reference.list': { worktree: workspace, references: [] },
      'worktree.create': { worktree: workspace },
      ...overrides
    })
  }

  const api = (command: string) => run(command, '/tmp/api')
  const linking = (linkedItems: unknown[]) => expect.objectContaining({ linkedItems })
  const lookedUp = (key: string, siteId = site.id) =>
    expect(callMock).toHaveBeenCalledWith('jira.lookupIssueSummary', { key, siteId })
  const expectNotCalled = (method: string) =>
    expect(callMock).not.toHaveBeenCalledWith(method, expect.anything())

  function expectNoWrite(): void {
    expect(calledMethods()).not.toContain('worktree.set')
    expect(calledMethods()).not.toContain('worktree.create')
    expect(calledMethods()).not.toContain('folderWorkspace.update')
  }

  it('adds a lowercase Jira key with its title using existing delta storage', async () => {
    await api(ADD)
    lookedUp('ENG-123')
    expect(callMock).toHaveBeenCalledWith(
      'worktree.set',
      expect.objectContaining({
        linkedItemsBase: [],
        linkedItems: [attachment],
        linkedItemsSelectionChanged: false
      })
    )
  })

  it('uses the selected execution host for Jira lookup and workspace mutation', async () => {
    await api(`${ADD} --environment remote`)
    expect(runtimeClientConstructorMock).toHaveBeenCalledWith(undefined, 'remote')
    lookedUp('ENG-123')
    expect(callMock).toHaveBeenCalledWith('reference.list', { worktree: 'name:api' })
    expect(callMock).toHaveBeenCalledWith('worktree.set', expect.anything())
  })

  it('refuses ambiguous sites rather than using activeSiteId', async () => {
    responses({
      'jira.status': {
        sites: [site, { ...site, id: 'other' }],
        selectedSiteId: 'all',
        activeSiteId: site.id
      }
    })
    await api(ADD)
    expect(stderr()).toContain('--reference-site')
    expectNoWrite()
    expectNotCalled('jira.lookupIssueSummary')
  })

  it.each(['all', 'missing'])('rejects invalid explicit site %s before lookup', async (id) => {
    await api(`${ADD} --reference-site ${id}`)
    expect(console.error).toHaveBeenCalled()
    expectNotCalled('jira.lookupIssueSummary')
    expectNoWrite()
  })

  it('selects an explicit site including a Server context path', async () => {
    const server = {
      ...site,
      id: 'server',
      siteUrl: 'https://jira.example/jira',
      authType: 'server'
    }
    const serverIssue = { ...issue, siteId: server.id, url: `${server.siteUrl}/browse/ENG-123` }
    responses({
      'jira.status': { sites: [site, server], selectedSiteId: 'all' },
      'jira.lookupIssueSummary': serverIssue
    })
    await api(`${ADD} --reference-site ${server.id}`)
    lookedUp('ENG-123', server.id)
    expect(callMock).toHaveBeenCalledWith(
      'worktree.set',
      linking([{ ...parseWorkspaceReferenceUrl(serverIssue.url), title: issue.title }])
    )
  })

  it.each([
    null,
    { ...issue, key: 'ENG-124' },
    { ...issue, siteId: 'other' },
    { ...issue, url: 'https://example.atlassian.net.evil.example/browse/ENG-123' },
    { ...issue, url: `${site.siteUrl}/other/browse/ENG-123` },
    { ...issue, url: `${site.siteUrl}/browse/ENG-124` },
    { ...issue, title: '' }
  ])('rejects an absent or mismatched summary %#', async (summary) => {
    responses({ 'jira.lookupIssueSummary': summary })
    await api(ADD)
    expect(console.error).toHaveBeenCalled()
    expectNoWrite()
  })

  it('preserves Jira lookup errors without reading or updating workspace storage', async () => {
    responses({
      'jira.lookupIssueSummary': new RuntimeClientError('rpc_error', 'jira_summary_lookup:auth')
    })
    await api(ADD)
    expect(stderr()).toContain('jira_summary_lookup:auth')
    expectNotCalled('reference.list')
    expectNoWrite()
  })

  it('validates mixed URLs and keys before any request', async () => {
    await api(`reference add ENG-123 ${reviewUrl} invalid --worktree name:api`)
    expect(callMock).not.toHaveBeenCalled()
  })

  it('deduplicates a key and its URL without losing the resolved title', async () => {
    await api(`reference add ${reviewUrl} eng-123 ${issue.url} ENG-123 --worktree name:api`)
    expect(callMock).toHaveBeenCalledWith('worktree.set', linking([review, attachment]))
    expect(calledMethods().filter((m) => m === 'jira.lookupIssueSummary')).toHaveLength(1)
  })

  it('keeps stored metadata for an already linked issue and produces no write', async () => {
    const stored = { ...attachment, title: 'Existing title' }
    responses({
      'reference.list': {
        worktree: workspace,
        references: [{ ...stored, key: getWorkspaceReferenceIdentity(stored), selected: false }]
      }
    })
    await api(`${ADD} --json`)
    expectNoWrite()
    expect(loggedJson().result.changes[0]).toMatchObject({
      changed: false,
      reason: 'already_linked'
    })
  })

  it('adds to a folder through the existing folder update', async () => {
    responses({
      'reference.list': {
        worktree: { ...workspace, id: 'folder:folder1', kind: 'folder' },
        references: []
      }
    })
    await api(ADD)
    expect(callMock).toHaveBeenCalledWith('folderWorkspace.update', {
      folderWorkspaceId: 'folder1',
      updates: {
        linkedItemsBase: [],
        linkedItems: [attachment],
        linkedItemsSelectionChanged: false
      }
    })
  })

  it('resolves create references before workspace creation', async () => {
    await api(CREATE)
    const methods = calledMethods()
    expect(methods.indexOf('jira.lookupIssueSummary')).toBeLessThan(
      methods.indexOf('worktree.create')
    )
    expect(callMock).toHaveBeenCalledWith('worktree.create', linking([attachment]))
  })

  it('creates nothing when the Jira reference cannot resolve', async () => {
    responses({ 'jira.lookupIssueSummary': null })
    await api(CREATE)
    expectNoWrite()
  })

  it('creates with an explicitly selected Jira site', async () => {
    responses({
      'jira.status': { sites: [site, { ...site, id: 'other' }], selectedSiteId: 'all' }
    })
    await api(`${CREATE} --reference-site ${site.id}`)
    lookedUp('ENG-123')
    expect(callMock).toHaveBeenCalledWith('worktree.create', linking([attachment]))
  })

  it('writes nothing if a later Jira key does not resolve', async () => {
    await api('reference add ENG-123 ENG-124 --worktree name:api')
    lookedUp('ENG-124')
    expect(console.error).toHaveBeenCalled()
    expectNoWrite()
  })

  it('validates required create flags before Jira lookup', async () => {
    await api('worktree create --repo id:repo --no-parent --reference ENG-123')
    expect(callMock).not.toHaveBeenCalled()
    expect(stderr()).toContain('--name')
  })

  it('keeps full Jira URLs usable without a saved Jira connection', async () => {
    responses({ 'status.get': { capabilities: [WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY] } })
    await api(`reference add ${issue.url} --worktree name:api`)
    expect(callMock).not.toHaveBeenCalledWith('jira.status')
    expect(callMock).toHaveBeenCalledWith(
      'worktree.set',
      linking([parseWorkspaceReferenceUrl(issue.url)])
    )
  })

  it('requires Jira agent capability before resolving keys', async () => {
    responses({ 'status.get': { capabilities: [WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY] } })
    await api(ADD)
    expect(stderr()).toContain('Update Quirky')
    expect(callMock).not.toHaveBeenCalledWith('jira.status')
    expectNoWrite()
  })
})
