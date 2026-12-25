import { expect, it } from 'vitest'
import { BASE_COMMIT } from '../fixtures/compared-sources'
import { driftCaseWorkspace } from '../fixtures/drift-case-workspace'
import { DRIFT_CASES } from '../fixtures/drift-cases'
import { pairedAnswer } from '../fixtures/explorer-caller'
import { openContext } from './review-context'

const caseOf = (id: number) => DRIFT_CASES.find((one) => one.id === id)!
const denied = 'scope_denied'

it('gives a window and a paired device what the tool says about runs', async () => {
  const workspace = await driftCaseWorkspace(caseOf(3))
  const { approval, directory, host, panel, tool } = workspace
  const { workspaceId } = host
  const input = { workspaceId, of: { objectiveId: approval.objectiveId } }
  const answer = await panel().ask('explorer.drift', input)
  expect(answer).toEqual(await tool('find_behavior_drift', { ...input, runsOnly: true }))
  expect(answer).toMatchObject({
    findings: [{ scenarioId: 'SC-1' }],
    counts: { changed: null, missingChecks: null }
  })
  expect(approval.state.verified).toBe(0)
  expect(await panel('paired-device').ask('explorer.drift', input)).toEqual(
    pairedAnswer(answer, workspaceId, directory)
  )

  approval.approve((text) => text.replace('A prompt', 'See /Users/me/notes.txt. A prompt'))
  const titled = (path: string) => ({
    scenarios: [{ title: expect.stringContaining(`See ${path}`) }]
  })
  expect(await panel().ask('explorer.drift', input)).toMatchObject(titled('/Users/me/notes.txt'))
  expect(await panel('paired-device').ask('explorer.drift', input)).toMatchObject(
    titled('[redacted-path]')
  )
})

it('shows nothing of a run to another project, or once the grant ended', async () => {
  const { host, open, panel } = await driftCaseWorkspace(caseOf(3))
  const { ask } = panel()
  const input = { workspaceId: host.workspaceId }
  await expect(ask('explorer.drift', { ...input, projectKey: 'project:p2' })).rejects.toThrow(
    denied
  )
  const { observations } = await open()
  const { run } = observations
  observations.run = (...asked) => {
    host.state.granted = false
    return run.apply(observations, asked)
  }
  await expect(ask('explorer.drift', input)).rejects.toThrow(denied)
  await expect(ask('explorer.drift', input)).rejects.toThrow(denied)
})

it('holds the runs of both versions of a comparison against the rules', async () => {
  const workspace = await driftCaseWorkspace(caseOf(21))
  const { approval, directory, host, open, panel, refresh, tool } = workspace
  const generationId = await refresh({ tree: 'head' })
  const before = { generationId: await refresh({ tree: 'base', base: BASE_COMMIT }) }
  const { resourceId } = await openContext(
    host.context(directory, 'desktop'),
    { kind: 'range', subject: 'before..after', index: { generationId }, before },
    open
  )
  const of = { objectiveId: approval.objectiveId }
  const asked = { contextId: resourceId.replace('context:', ''), of }
  const answer = await panel().ask('explorer.drift', asked)
  expect(answer).toMatchObject({ generation: { id: generationId }, findings: [{}] })
  expect(answer).toEqual(
    await tool('find_behavior_drift', {
      workspaceId: host.workspaceId,
      generationId,
      before,
      of,
      runsOnly: true
    })
  )
  expect(await panel().ask('explorer.drift', { ...asked, contextId: '0'.repeat(32) })).toEqual({
    status: 'unavailable',
    reason: 'context_unavailable'
  })
})
