import { expect, it } from 'vitest'
import { z } from 'zod'
import { explorerCaller, pairedAnswer } from '../fixtures/explorer-caller'
import { RETRIED_LAUNCH } from '../fixtures/failing-flows'
import { indexedWorkspace } from '../fixtures/indexed-workspace'

const suggested = z.object({
  proposals: z.array(z.object({ id: z.string(), kind: z.string() })),
  notes: z.array(z.object({ id: z.string(), state: z.string() }))
})

async function failingLaunch(kind: 'desktop' | 'paired-device' = 'desktop') {
  const workspace = indexedWorkspace(RETRIED_LAUNCH)
  const question = {
    generationId: await workspace.refresh(),
    start: { path: 'src/launch.ts', symbol: 'launch' },
    target: { path: 'src/worker-host.ts', symbol: 'workers.start' },
    fault: 'lost_acknowledgement',
    depth: 4
  }
  const caller = explorerCaller(workspace, kind)
  const checks = async () => suggested.parse(await caller.ask('explorer.checks', question))
  const [first] = (await checks()).proposals
  const add = (more: Record<string, unknown> = {}) =>
    caller.ask('explorer.note', { ...question, checkId: first!.id, ...more })
  return { ...workspace, ...caller, question, checks, first: first!, add }
}

it('shows a phone what a window shows, and changes nothing for either', async () => {
  const workspace = await failingLaunch()
  const { ask, question, host, review, citations } = workspace
  const opened = host.state.opened
  const paired = explorerCaller(workspace, 'paired-device')
  for (const command of ['explorer.failure', 'explorer.checks']) {
    const answer = await ask(command, question)
    expect(answer).toMatchObject({ status: 'ok', generation: { id: question.generationId } })
    expect(await paired.ask(command, question)).toEqual(
      pairedAnswer(answer, host.workspaceId, workspace.directory)
    )
  }
  expect(review.writes + paired.review.writes).toBe(0)
  expect(citations.cited).toEqual([])
  // No source is read either, since the index has all of this.
  expect(host.state.opened).toBe(opened)
})

it.each(['desktop', 'paired-device'] as const)(
  'adds the check a %s user picks to the review notes, once',
  async (kind) => {
    const { add, checks, first, host, review, citations } = await failingLaunch(kind)
    expect((await checks()).notes).toEqual([])
    expect(await add()).toEqual({ status: 'ok', note: 'added' })
    const line = RETRIED_LAUNCH['src/launch.ts']
      .split('\n')
      .findIndex((text) => text.includes('workers.start('))
    const lines = { start: line + 1, end: line + 1 }
    expect(review.added).toMatchObject([
      { workspaceId: host.workspaceId, key: first.id, path: 'src/launch.ts', lines }
    ])
    expect(review.added[0]!.body).toContain('workers.start is started exactly once.')
    expect(citations.cited).toMatchObject([{ revision: { tree: 'working' }, lines }])

    expect(await add()).toEqual({ status: 'ok', note: 'already_added' })
    expect((await checks()).notes).toEqual([{ id: first.id, state: 'open' }])
    review.sent.add(first.id)
    expect((await checks()).notes).toEqual([{ id: first.id, state: 'sent' }])
  }
)

it('says why a check was not added, and adds nothing then', async () => {
  const { add, citations, review } = await failingLaunch()
  const refused = (reason: string) => ({ status: 'unavailable', reason })
  citations.check = { state: 'unsupported', reason: 'remote' }
  expect(await add()).toEqual(refused('remote'))
  citations.check = { state: 'changed' }
  expect(await add()).toEqual(refused('changed'))
  citations.check = { state: 'available' }
  expect(await add({ checkId: 'f'.repeat(32) })).toEqual(refused('check_unavailable'))
  expect(await add({ body: 'npm test' })).toEqual(refused('invalid_argument'))
  expect(review.writes).toBe(0)
  review.answer = 'too_many_notes'
  expect(await add()).toEqual(refused('too_many_notes'))
  expect(review.added).toEqual([])
})

it('refuses every question once the grant is gone', async () => {
  const { add, ask, question, host, review } = await failingLaunch('paired-device')
  host.state.granted = false
  await expect(ask('explorer.failure', question)).rejects.toThrow('scope_denied')
  await expect(ask('explorer.checks', question)).rejects.toThrow('scope_denied')
  await expect(add()).rejects.toThrow('scope_denied')
  expect(review.writes).toBe(0)
})
