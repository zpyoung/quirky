import { expect, it } from 'vitest'
import { z } from 'zod'
import { openContext } from './explorer/review-context'
import { explorerCaller } from './fixtures/explorer-caller'
import { LOOP_RUNS, loopBinding } from './fixtures/interrupted-loop'
import { matchedWorkspace } from './fixtures/matched-run'
import { provideObservations } from './observation-provider'
import { withPairedWorkspaceIds } from './paired-workspace-ids'

const HOST_ID = 'worktree:r1::/Users/dev/work/shop'
const PAIRED_ID = expect.stringMatching(/^worktree:[a-f0-9]{32}\/shop$/)

async function recordedShop() {
  const workspace = await matchedWorkspace({ workspaceId: HOST_ID })
  const { run, text } = LOOP_RUNS.failed
  await workspace.imported(text, { binding: loopBinding(HOST_ID, run) })
  return workspace
}

it('tells a paired device which workspace an index and a run are of without its host path', async () => {
  const workspace = await recordedShop()
  const { directory, host, index, open } = workspace
  const desktop = explorerCaller(workspace)
  const { resourceId } = await openContext(
    desktop.context(),
    {
      kind: 'review',
      subject: 'review-1',
      label: 'Review /Users/dev/work/shop now',
      index: { workspaceId: HOST_ID, tree: 'head' }
    },
    open
  )
  const contextId = resourceId.replace('context:', '')
  const { ask } = explorerCaller(workspace, 'paired-device')
  const indexes = await ask('explorer.indexes', { workspaceId: HOST_ID })
  const runs = await ask('explorer.runs')
  const opened = await ask('explorer.context', { contextId })
  const provided = await withPairedWorkspaceIds((context, raw, opening) =>
    provideObservations('observation_status', context, raw, opening)
  )(host.context(directory, 'paired-device'), {}, open)
  expect(indexes).toMatchObject({
    workspaceId: PAIRED_ID,
    workspaces: [PAIRED_ID],
    indexes: [{ generationId: index.generationId, workspaceId: PAIRED_ID }]
  })
  expect(runs).toMatchObject({ runs: [{ binding: { workspaceId: PAIRED_ID } }] })
  expect(opened).toMatchObject({ workspaceId: PAIRED_ID, label: 'Review [redacted-path] now' })
  expect(provided).toMatchObject({ approvals: [{ binding: { workspaceId: PAIRED_ID } }] })
  expect(JSON.stringify([indexes, runs, opened, provided])).not.toContain('/Users/')
  expect(await desktop.ask('explorer.context', { contextId })).toMatchObject({
    workspaceId: HOST_ID,
    label: 'Review /Users/dev/work/shop now'
  })
})

it('takes the ID it gave back, and no ID of another workspace', async () => {
  const workspace = await recordedShop()
  const { ask } = explorerCaller(workspace, 'paired-device')
  const {
    workspaces: [workspaceId]
  } = z.object({ workspaces: z.array(z.string()) }).parse(await ask('explorer.indexes'))
  const build = { operationId: 'refresh-1', tree: 'working' }
  expect(await ask('explorer.refresh', { ...build, workspaceId })).toMatchObject({
    status: 'ready',
    index: { workspaceId }
  })
  const other = `worktree:${'0'.repeat(32)}/shop`
  await expect(ask('explorer.refresh', { ...build, workspaceId: other })).rejects.toThrow(
    'scope_denied'
  )
})
