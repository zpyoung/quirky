import { describe, expect, it } from 'vitest'
import type { WorkspaceViewSummary } from '../shared/workspace-view/workspace-view-listing'
import { DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS } from '../shared/fork-workspace-view-filters/workspace-view-activity-filters'
import { NO_WORKSPACE_ROW_FILTERS } from '../shared/workspace-view/workspace-row-filters'
import { AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY } from '../shared/agent-session-runtime-capabilities'
import { QUIRKY_AGENT_SESSION_ID_ENV } from '../shared/agent-session-caller-env'
import {
  callMock,
  calledMethods,
  expectUsageError,
  listEnvironmentsMock,
  listing,
  logged,
  loggedJson,
  rejectNext,
  reply,
  rpcFailure,
  run,
  runtimeClientConstructorMock,
  stderr,
  useCli,
  worktree
} from './cli-main-fixture'
import { pairRuntimeEnvironment } from './index-test-harness'

const REVIEW: WorkspaceViewSummary = {
  id: 'v1',
  name: 'In review',
  kind: 'saved',
  starred: true,
  filters: { ...NO_WORKSPACE_ROW_FILTERS, tags: ['urgent'] },
  activityFilters: DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
  groupBy: 'repo',
  sortBy: 'recent',
  deletedTags: [],
  unresolvedTags: []
}

describe('saved view CLI', () => {
  useCli()

  it('lists views by id and name', async () => {
    reply({ views: [REVIEW, { ...REVIEW, id: 'v2', name: 'Later', starred: false }] })

    await run('view list')

    expect(callMock).toHaveBeenCalledWith('workspaceView.list', undefined)
    expect(logged()).toBe('v1\tIn review\tsaved\tstarred\nv2\tLater\tsaved')
  })

  it('shows a view named with a space', async () => {
    reply({ view: { ...REVIEW, deletedTags: ['release'] } })

    await run(['view', 'show', 'In review'])

    expect(callMock).toHaveBeenCalledWith('workspaceView.show', { view: 'In review' })
    expect(logged()).toContain('groupBy: repo')
    expect(logged()).toContain('tags: ["urgent"]')
    expect(logged()).toContain('note: "In review" ignores deleted tags: release')
  })

  it('still prints a chat view for `view show --id`', async () => {
    process.env[QUIRKY_AGENT_SESSION_ID_ENV] = 'session-1'
    try {
      reply(
        { capabilities: [AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY] },
        { spec: {}, version: 2, closed: false }
      )

      await run('view show --id chat-view')
    } finally {
      delete process.env[QUIRKY_AGENT_SESSION_ID_ENV]
    }

    expect(callMock).toHaveBeenLastCalledWith('agentSession.view.get', {
      sessionId: 'session-1',
      viewId: 'chat-view'
    })
  })

  it('needs exactly one view to show', async () => {
    await expectUsageError('view show', 'Missing required --view')
    await expectUsageError('view show v1 --id chat-view', 'not both')
  })

  it('asks the host to resolve `worktree list --view` and prints the view with its rows', async () => {
    const row = worktree()
    reply({ ...listing(row), view: REVIEW })

    await run('worktree list --view v1 --repo id:repo-1 --limit 5 --json')

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('workspaceView.worktrees', {
      view: 'v1',
      repo: 'id:repo-1',
      limit: 5
    })
    expect(loggedJson().result).toMatchObject({ worktrees: [{ id: row.id }], view: { id: 'v1' } })
  })

  it('says a view is empty and which tags it could not use', async () => {
    reply({ ...listing(), view: { ...REVIEW, unresolvedTags: ['urgent'] } })

    await run('worktree list --view v1')

    expect(logged()).toContain('No worktrees found.')
    expect(stderr()).toContain('filters by tags this host does not have: urgent')
    expect(process.exitCode).toBeUndefined()
  })

  it('refuses an empty --view instead of listing every worktree', async () => {
    await expectUsageError(['worktree', 'list', '--view', ''], 'Missing value for --view')
  })

  it('exits with the ids to choose from when a name is ambiguous', async () => {
    const views = [
      { id: 'v1', name: 'Mine' },
      { id: 'v2', name: 'mine' }
    ]
    callMock.mockRejectedValueOnce(
      rpcFailure({
        code: 'conflict',
        message: '2 views on this host are named "mine".',
        data: { reason: 'view_ambiguous', next: [], views }
      })
    )

    await run('worktree list --view mine --json')

    expect(loggedJson().error).toMatchObject({
      code: 'conflict',
      data: { reason: 'view_ambiguous', views }
    })
    expect(process.exitCode).toBe(5)
  })

  it.each(['view list', 'view show v1', 'worktree list --view v1'])(
    'names the version gap and never lists unfiltered on an older host: %s',
    async (command) => {
      rejectNext('method_not_found', 'Unknown method')

      await run(command)

      expect(stderr()).toContain('does not support saved views yet')
      expect(calledMethods()).toHaveLength(1)
      expect(process.exitCode).not.toBeUndefined()
    }
  )

  it("reads the selected paired server's own views", async () => {
    pairRuntimeEnvironment(listEnvironmentsMock, 'env-paired', 'm4air')
    reply({ ...listing(), view: REVIEW })

    await run('worktree list --view v1 --environment m4air --json')

    expect(runtimeClientConstructorMock).toHaveBeenCalledWith(undefined, 'm4air')
    expect(calledMethods()).toEqual(['workspaceView.worktrees'])
  })
})
