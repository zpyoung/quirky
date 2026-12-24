import { memoryStore } from './issues-fixtures'
import { describe, expect, it, vi } from 'vitest'
import type { PRInfo } from './pull-request'
import { IssueStore } from './issue-store'
import { agentActor, fixtureCatalog, HUMAN, QUIRKY_TARGET } from './issues-fixtures'
import { IssuesService } from './issues-service'
import { PullRequestIssueLinker } from './pr-issue-linking'

const WORKTREE_ID = 'repo-quirky::/work/quirky'

function setup() {
  const store = new IssueStore(memoryStore(), () => {})
  const service = new IssuesService({
    db: store,
    approved: () => new Set(['project:p-quirky']),
    catalog: () => fixtureCatalog()
  })
  return { service, linker: new PullRequestIssueLinker(service) }
}

async function file(service: IssuesService, title: string): Promise<string> {
  const result = await service.create({ target: QUIRKY_TARGET, kind: 'task', title }, HUMAN)
  if (result.kind !== 'created') {
    throw new Error('expected the issue to be created')
  }
  return result.issue.id
}

function pullRequest(overrides: Partial<PRInfo> = {}): PRInfo {
  return {
    number: 812,
    title: 'Arm reattach quarantine on all PTY swaps',
    state: 'open',
    url: 'https://github.com/acme/quirky/pull/812',
    checksStatus: 'pending',
    updatedAt: '2026-11-30T00:00:00Z',
    mergeable: 'MERGEABLE',
    headRefName: 'qrk-1-reattach-quarantine',
    ...overrides
  }
}

async function issueState(service: IssuesService, id: string) {
  const { issue } = await service.get({ id, target: QUIRKY_TARGET })
  const link = issue.linkedWork.find((work) => work.kind === 'pr')
  return { status: issue.status, link }
}

describe('pull request linking and closing', () => {
  it('closes issues named by branch and by a closing word, and only links a passing mention', async () => {
    const { service, linker } = setup()
    const branchIssue = await file(service, 'Quarantine on swap paths')
    const closingIssue = await file(service, 'Second swap path')
    const mentionedIssue = await file(service, 'Unrelated mention')
    await service.update({ id: branchIssue, target: QUIRKY_TARGET, status: 'in_progress' }, HUMAN)
    await service.update({ id: closingIssue, target: QUIRKY_TARGET, status: 'todo' }, HUMAN)
    const fetchBody = async () => `fixes ${closingIssue}, see ${mentionedIssue}`

    await linker.observe({ worktreeId: WORKTREE_ID, pr: pullRequest(), fetchBody })
    expect((await issueState(service, branchIssue)).status).toBe('in_progress')

    await linker.observe({
      worktreeId: WORKTREE_ID,
      pr: pullRequest({ state: 'merged' }),
      fetchBody
    })

    const branch = await issueState(service, branchIssue)
    expect(branch.status).toBe('done')
    expect(branch.link).toMatchObject({ number: 812, state: 'merged', via: 'branch' })
    const closing = await issueState(service, closingIssue)
    expect(closing.status).toBe('done')
    expect(closing.link).toMatchObject({ state: 'merged', via: 'body' })
    const mentioned = await issueState(service, mentionedIssue)
    expect(mentioned.status).toBe('backlog')
    expect(mentioned.link).toMatchObject({ state: 'merged', via: 'body' })
  })

  it('closes the issue whose worktree was started, even when the PR names no id', async () => {
    const { service, linker } = setup()
    const id = await file(service, 'Started from the app')
    await service.startWork(
      {
        id,
        target: QUIRKY_TARGET,
        agent: 'claude',
        session: { terminalHandle: 'term-1', paneKey: 'pane-1' },
        sessionLabel: 'Claude',
        worktree: { worktreeId: WORKTREE_ID, name: 'quirky' }
      },
      agentActor()
    )

    await linker.observe({
      worktreeId: WORKTREE_ID,
      pr: pullRequest({ headRefName: 'feature/no-id', title: 'No id here', state: 'merged' })
    })

    const state = await issueState(service, id)
    expect(state.status).toBe('done')
    expect(state.link).toMatchObject({ via: 'started' })
  })

  it('keeps the merged PR description on the issue it closes, once', async () => {
    const { service, linker } = setup()
    const id = await file(service, 'Pause and change speed from the keyboard')
    await service.startWork(
      {
        id,
        target: QUIRKY_TARGET,
        agent: 'claude',
        session: { terminalHandle: 'term-1', paneKey: 'pane-1' },
        sessionLabel: 'claude',
        worktree: { worktreeId: WORKTREE_ID, name: 'wrk-12-pause-and-change-speed-from' }
      },
      agentActor()
    )
    // words the Runewright agent wrote when it merged its PR
    const summary =
      'Space now pauses and resumes a wave, F switches between normal and 2x speed, and both buttons show their key.\n\n' +
      'How the keys behave:\n- After a click: Space still pauses the wave after you have clicked 2x speed.'
    const pr = pullRequest({
      number: 25,
      title: `${id} Pause and change speed from the keyboard`,
      headRefName: 'wrk-12-pause-and-change-speed-from',
      url: 'https://github.com/acme/runewright/pull/25',
      state: 'merged'
    })

    await linker.observe({ worktreeId: WORKTREE_ID, pr, fetchBody: async () => `${summary}\n` })
    await linker.observe({ worktreeId: WORKTREE_ID, pr, fetchBody: async () => summary })

    const { issue, activity } = await service.get({ id, target: QUIRKY_TARGET })
    expect(issue.status).toBe('done')
    expect(issue.linkedWork).toContainEqual(
      expect.objectContaining({ kind: 'pr', number: 25, url: pr.url, state: 'merged' })
    )
    expect(activity.filter((item) => item.type === 'comment').map((item) => item.body)).toEqual([
      summary
    ])
  })

  it('links a PR closed without merging and leaves every status alone', async () => {
    const { service, linker } = setup()
    const id = await file(service, 'Quarantine')
    await service.update({ id, target: QUIRKY_TARGET, status: 'in_progress' }, HUMAN)

    await linker.observe({
      worktreeId: WORKTREE_ID,
      pr: pullRequest({ headRefName: `${id.toLowerCase()}-quarantine`, state: 'closed' })
    })

    const state = await issueState(service, id)
    expect(state.status).toBe('in_progress')
    expect(state.link).toMatchObject({ state: 'closed' })
  })

  it('does not reopen-close an issue that was reopened after its PR merged', async () => {
    const { service, linker } = setup()
    const id = await file(service, 'Quarantine')
    const pr = pullRequest({ headRefName: `${id.toLowerCase()}-quarantine`, state: 'merged' })

    await linker.observe({ worktreeId: WORKTREE_ID, pr })
    expect((await issueState(service, id)).status).toBe('done')
    await service.update({ id, target: QUIRKY_TARGET, status: 'todo' }, HUMAN)
    await linker.observe({ worktreeId: WORKTREE_ID, pr })

    expect((await issueState(service, id)).status).toBe('todo')
  })

  it('stops treating an id removed from the PR title as a closing reason, and still refreshes its link', async () => {
    const { service, linker } = setup()
    const kept = await file(service, 'Kept in the title')
    const dropped = await file(service, 'Dropped from the title')
    const title = (ids: string[]) => `Quarantine ${ids.join(' ')}`

    await linker.observe({
      worktreeId: WORKTREE_ID,
      pr: pullRequest({ headRefName: 'feature/no-id', title: title([kept, dropped]) })
    })
    await linker.observe({
      worktreeId: WORKTREE_ID,
      pr: pullRequest({
        headRefName: 'feature/no-id',
        title: title([kept]),
        state: 'merged',
        checksStatus: 'success'
      })
    })

    expect((await issueState(service, kept)).status).toBe('done')
    const droppedState = await issueState(service, dropped)
    expect(droppedState.status).toBe('backlog')
    expect(droppedState.link).toMatchObject({ state: 'merged', checks: 'success', via: 'body' })
  })

  it('closes on a later observation when the first merged body fetch failed', async () => {
    const { service, linker } = setup()
    const id = await file(service, 'Mentioned, then promoted to a closing word')
    const branch = { headRefName: 'feature/no-id', title: 'No id here' }

    await linker.observe({
      worktreeId: WORKTREE_ID,
      pr: pullRequest(branch),
      fetchBody: async () => `see ${id}`
    })
    await linker.observe({
      worktreeId: WORKTREE_ID,
      pr: pullRequest({ ...branch, state: 'merged' }),
      fetchBody: async () => {
        throw new Error('github unavailable')
      }
    })
    const held = await issueState(service, id)
    expect(held.status).toBe('backlog')
    expect(held.link).toMatchObject({ state: 'open' })

    await linker.observe({
      worktreeId: WORKTREE_ID,
      pr: pullRequest({ ...branch, state: 'merged' }),
      fetchBody: async () => `fixes ${id}`
    })

    const settled = await issueState(service, id)
    expect(settled.status).toBe('done')
    expect(settled.link).toMatchObject({ state: 'merged' })
  })

  it('retries an unavailable body on the next observation instead of caching it as empty', async () => {
    const { service, linker } = setup()
    const id = await file(service, 'Unrelated title')
    const pr = pullRequest({ title: 'Something else', headRefName: 'feature-x', state: 'merged' })

    await linker.observe({ worktreeId: WORKTREE_ID, pr, fetchBody: async () => null })
    const held = await issueState(service, id)
    expect(held.status).toBe('backlog')
    expect(held.link).toBeUndefined()

    await linker.observe({ worktreeId: WORKTREE_ID, pr, fetchBody: async () => `fixes ${id}` })
    const settled = await issueState(service, id)
    expect(settled.status).toBe('done')
    expect(settled.link).toMatchObject({ state: 'merged' })
  })

  it('retries a close that failed instead of recording the PR as merged', async () => {
    const { service, linker } = setup()
    const id = await file(service, 'Quarantine')
    const pr = pullRequest({ headRefName: `${id.toLowerCase()}-quarantine`, state: 'merged' })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(service, 'update').mockRejectedValueOnce(new Error('database is locked'))

    await linker.observe({ worktreeId: WORKTREE_ID, pr })
    const failed = await issueState(service, id)
    expect(failed.status).toBe('backlog')
    expect(failed.link).not.toMatchObject({ state: 'merged' })

    await linker.observe({ worktreeId: WORKTREE_ID, pr })

    const retried = await issueState(service, id)
    expect(retried.status).toBe('done')
    expect(retried.link).toMatchObject({ state: 'merged' })
  })

  it('fetches the body once per PR, then again the first time it is seen merged', async () => {
    const { service, linker } = setup()
    await file(service, 'Quarantine')
    const fetchBody = vi.fn(async () => 'body text')

    await linker.observe({ worktreeId: WORKTREE_ID, pr: pullRequest(), fetchBody })
    await linker.observe({ worktreeId: WORKTREE_ID, pr: pullRequest(), fetchBody })
    expect(fetchBody).toHaveBeenCalledTimes(1)
    await linker.observe({
      worktreeId: WORKTREE_ID,
      pr: pullRequest({ state: 'merged' }),
      fetchBody
    })
    await linker.observe({
      worktreeId: WORKTREE_ID,
      pr: pullRequest({ state: 'merged' }),
      fetchBody
    })
    expect(fetchBody).toHaveBeenCalledTimes(2)
  })

  it('ignores a worktree whose project has no issues', async () => {
    const { service, linker } = setup()

    await linker.observe({
      worktreeId: 'repo-mobile::/work/mobile',
      pr: pullRequest({ state: 'merged' })
    })

    expect((await service.summary({ target: { project: 'project:p-mobile' } })).perProject).toEqual(
      []
    )
  })
})
