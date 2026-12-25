import { expect, it } from 'vitest'
import { z } from 'zod'
import { explorerCaller, pairedAnswer } from '../fixtures/explorer-caller'
import { LOOP_RUNS, LOOP_STEPS, loopBinding } from '../fixtures/interrupted-loop'
import { LOOP_START, LOOP_WORKSPACE } from '../fixtures/interrupted-loop-workspace'
import { matchedWorkspace } from '../fixtures/matched-run'

const observedAnswer = z.object({ spans: z.array(z.object({ id: z.string() })) })

async function recordedLoop() {
  const workspace = await matchedWorkspace({
    files: { ...LOOP_WORKSPACE, 'steps.json': LOOP_STEPS }
  })
  const { run, text } = LOOP_RUNS.failed
  const binding = loopBinding(workspace.host.workspaceId, run)
  const approvalId = await workspace.imported(text, { binding })
  const input = { ...workspace.index, approvalId, start: LOOP_START, files: ['steps.json'] }
  return { ...workspace, approvalId, binding, input }
}

it('gives a window and a paired device the same recorded path, also after a restart', async () => {
  const workspace = await recordedLoop()
  const { approvalId, binding, host, input, match, restart } = workspace
  const { ask } = explorerCaller(workspace)
  expect(await ask('explorer.runs')).toEqual({
    status: 'ok',
    runs: [{ approvalId, binding: { ...binding, member: null } }]
  })
  const answer = await ask('explorer.observed', input)
  expect(answer).toEqual(await match(approvalId))
  expect(answer).toMatchObject({ coverage: { spans: { held: 4, expected: 5 } } })

  const ids = observedAnswer.parse(answer).spans.map(({ id }) => id)
  restart()
  const paired = explorerCaller(workspace, 'paired-device')
  expect(await paired.ask('explorer.observed', input)).toEqual(
    pairedAnswer(answer, host.workspaceId, workspace.directory)
  )
  expect(await paired.ask('explorer.evidence', { approvalId, ids })).toMatchObject({
    status: 'ok',
    spans: expect.arrayContaining(ids.map((id) => expect.objectContaining({ id })))
  })
})

it('lists no run that may not be read, and refuses to show one', async () => {
  const workspace = await recordedLoop()
  const { approvalId, call, host, input, owner } = workspace
  const { ask } = explorerCaller(workspace)
  const { spans } = observedAnswer.parse(await ask('explorer.observed', input))
  await expect(ask('explorer.runs', { projectKey: 'project:p2' })).rejects.toThrow('scope_denied')
  expect(await ask('explorer.observed', { ...input, files: ['../steps.json'] })).toEqual({
    status: 'unavailable',
    reason: 'invalid_argument'
  })

  const waiting = loopBinding(host.workspaceId, LOOP_RUNS.recovered.run)
  await call('request_observations', { binding: waiting })
  expect(owner.state.open.size).toBe(1)
  expect(await ask('explorer.runs')).toMatchObject({ runs: [{ approvalId }] })

  await call('erase_observations', { approvalId })
  expect(await ask('explorer.runs')).toEqual({ status: 'ok', runs: [] })
  const erased = { status: 'unavailable', reason: 'erased' }
  expect(await ask('explorer.observed', input)).toMatchObject(erased)
  const evidence = { approvalId, ids: spans.slice(0, 1).map(({ id }) => id) }
  expect(await ask('explorer.evidence', evidence)).toMatchObject(erased)
  host.state.granted = false
  await expect(ask('explorer.observed', input)).rejects.toThrow('scope_denied')
})
