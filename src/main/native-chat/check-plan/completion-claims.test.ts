import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_SESSION_RESTART_CONTINUATION_MESSAGE } from '../../../shared/agent-session-restart-continuation'
import { chatReviewLink, chatReviewNoticeBody } from '../../../shared/native-chat-review'
import type { CompletionClaim } from '../../../shared/verification-checklist'
import { closeProviderTimelineRigs } from '../agent-session-timeline/provider-timeline-assembler-test-support'
import {
  CHAT,
  ciCheck,
  openCheckPlanChat,
  removeCheckPlanChats
} from './check-plan-chat-test-support'
import { evidenceId } from './evidence-id'
import { itemIdOf, openObservedChat } from './observed-check-plan-chat-test-support'

afterEach(async () => {
  await closeProviderTimelineRigs()
  removeCheckPlanChats()
})

const runId = (name: string) => evidenceId('run', itemIdOf(name))
const kinds = ({ warnings }: CompletionClaim) => warnings.map(({ item, kind }) => `${item} ${kind}`)
const ALWAYS_OPEN = ['check:ui missing', 'check:speed unsupported']

async function openClaimingChat(...how: Parameters<typeof openObservedChat>) {
  const observed = await openObservedChat(how[0] ?? 'folder', how[1] ?? {})
  const { chat, append, turn, run, rows } = observed
  const lists = () => rows().flatMap(({ checklist }) => checklist ?? [])
  let turns = 0
  return {
    ...observed,
    lists,
    /** A turn that edits when it has something to write, runs its commands and then ends. */
    work: async (
      {
        write,
        check,
        commands = ['true'],
        report
      }: {
        write?: string
        check?: 'completed' | 'failed'
        commands?: string[]
        report?: { state: 'completed' | 'failed'; claim: string; check?: string }
      },
      end: 'completed' | 'interrupted' = 'completed'
    ): Promise<string> => {
      turns += 1
      const id = `turn-${turns}`
      await turn(id, 'running')
      if (write) {
        chat.write('src/retry.ts', write)
      }
      if (check) {
        await run(`check-${turns}`, id, undefined, check)
      }
      for (const [at, command] of commands.entries()) {
        await append(
          `call-${turns}-${at}`,
          { kind: 'tool-call', name: 'bash', input: { command }, state: 'completed' },
          id
        )
      }
      if (report) {
        await append(
          `report-${turns}`,
          {
            kind: 'tool-call',
            name: 'present',
            input: { data: { checks: [{ id: report.check ?? 'unit', claim: report.claim }] } },
            state: report.state
          },
          id
        )
      }
      await turn(id, end)
      return evidenceId('turn', itemIdOf(id))
    },
    claim: (): CompletionClaim => {
      const claim = lists().findLast(({ superseded }) => !superseded)?.claim
      if (!claim) {
        throw new Error('no claim')
      }
      return claim
    }
  }
}

it('keeps a claim as it was made and adds what became of its checks, also after a restart', async () => {
  const { chat, work, claim, lists, restart } = await openClaimingChat()
  const id = await work({ write: 'edited\n', check: 'completed' })
  const madeOn = chat.records.claim(CHAT, id)?.input
  const made = claim()
  expect(made).toMatchObject({ id, reported: [], observed: [], later: [] })
  expect(kinds(made)).toEqual(ALWAYS_OPEN)

  const second = await work({ write: 'edited again\n' })
  expect(claim().warnings[0]).toEqual({
    item: 'check:unit',
    kind: 'stale',
    reported: [second],
    observed: [runId('check-1')],
    verified: []
  })
  const [first] = lists()
  expect(first).toMatchObject({ superseded: true, claim: { ...made, later: [expect.anything()] } })
  expect(first?.claim?.later[0]).toMatchObject({
    item: 'check:unit',
    from: 'passed',
    to: 'stale',
    reason: 'input_changed',
    evidence: [runId('check-1')]
  })

  const before = lists()
  await restart()
  expect(lists()).toEqual(before)

  await work({ check: 'completed' })
  expect(kinds(claim())).toEqual(ALWAYS_OPEN)
  expect(lists()[0]).toEqual(first)
  // The record says what each update was judged on. The row in the chat has no use for it.
  const [update] = chat.records.claimUpdates(CHAT, id)
  expect(update).toMatchObject({ to: 'stale', input: { kind: madeOn?.kind } })
  expect(update?.input?.id).not.toBe(madeOn?.id)
  expect(first?.claim?.later[0]).not.toHaveProperty('input')
  expect(lists()[1]?.claim?.later.at(-1)).toMatchObject({
    from: 'stale',
    to: 'passed',
    evidence: [runId('check-3')]
  })
})

it.each([
  ['pass', 'completed', 'passed'],
  ['failure', 'failed', 'failed']
] as const)(
  'says that a %s no longer applies once its files are back',
  async (_name, check, was) => {
    const { chat, work, claim, lists, restart } = await openClaimingChat()
    await work({ write: 'edited\n', check })
    const made = claim()
    chat.write('src/retry.ts', 'start\n')
    await restart()
    expect(lists().at(-1)?.items).toEqual([])
    expect(claim()).toMatchObject({ id: made.id, reported: [], warnings: [] })
    expect(claim().later).toMatchObject([
      { item: 'check:unit', from: was, to: 'stale', reason: 'input_changed' }
    ])
  }
)

it('calls a claim whose fix was taken back stale, and not contradicted by the older failure', async () => {
  const { chat, work, claim, lists, restart } = await openClaimingChat()
  await work({ write: 'broken\n', check: 'failed' })
  expect(kinds(claim())).toEqual(['check:unit contradicted', ...ALWAYS_OPEN])
  const fixed = await work({ write: 'fixed\n', check: 'completed' })
  chat.write('src/retry.ts', 'broken\n')
  await restart()
  expect(lists().at(-1)?.items[0]).toMatchObject({ id: 'check:unit', status: 'failed' })
  expect(claim()).toMatchObject({ id: fixed, later: [{ from: 'passed', to: 'failed' }] })
  expect(claim().warnings[0]).toMatchObject({ kind: 'stale', verified: [runId('check-1')] })
})

it('goes on linking changes to the claim that is shown while later turns add nothing', async () => {
  const { work, claim, lists, chat } = await openClaimingChat()
  const passed = await work({ write: 'edited\n', check: 'completed' })
  const quiet = await work({})
  expect(claim().id).toBe(passed)
  const wrong = await work({ write: 'broken\n', check: 'failed' })
  await work({})
  await work({})
  expect(claim().id).toBe(wrong)
  await work({ write: 'fixed\n', check: 'completed' })

  const changes = (id: string) =>
    lists()
      .find((list) => list.claim?.id === id)
      ?.claim?.later.map(({ from, to, evidence }) => [from, to, ...evidence])
  expect(changes(passed)).toEqual([['passed', 'failed', runId('check-3')]])
  expect(changes(wrong)).toEqual([['failed', 'passed', runId('check-6')]])
  // The turn without a row of its own is followed as well, in case CI answers for it.
  expect(chat.records.claimUpdates(CHAT, quiet)).toMatchObject([{ from: 'passed', to: 'failed' }])
})

it('keeps a claim that is still shown, however many came since', async () => {
  const { records } = openCheckPlanChat('folder')
  const save = (id: string) =>
    records.saveClaim(
      CHAT,
      {
        id,
        at: 1,
        input: { kind: 'folder-manifest', id: 'files' },
        requirements: { coverage: 'none', revision: null },
        reported: [],
        standings: []
      },
      ['turn:shown']
    )
  for (const id of [
    'turn:shown',
    'turn:quiet',
    ...Array.from({ length: 60 }, (_, at) => `turn:${at}`)
  ]) {
    save(id)
  }
  expect(records.claim(CHAT, 'turn:shown')).not.toBeNull()
  expect(records.claim(CHAT, 'turn:quiet')).toBeNull()
})

it('judges finished turns though later requests already changed what they left', async () => {
  const { chat, append, turn, run, idle, lists, claim, hostGone, hostBack } =
    await openClaimingChat()
  const edit = (content: string, turnId: string) => {
    chat.write('src/retry.ts', content)
    const input = { path: 'src/retry.ts', content }
    return append(
      `edit-${turnId}`,
      { kind: 'tool-call', name: 'write', input, state: 'completed' },
      turnId
    )
  }
  await turn('turn-1', 'running')
  await edit('broken\n', 'turn-1')
  await run('check-1', 'turn-1', undefined, 'failed')
  await append(
    'report-1',
    {
      kind: 'tool-call',
      name: 'present',
      input: { data: { checks: [{ id: 'unit', claim: 'passed' }] } },
      state: 'completed'
    },
    'turn-1'
  )
  // The host learns of both ends and of what came after them all at once.
  hostGone()
  await turn('turn-1', 'completed')
  await turn('turn-2', 'running')
  await edit('broken again\n', 'turn-2')
  await turn('turn-2', 'completed')
  await turn('turn-3', 'running')
  await edit('fixed\n', 'turn-3')
  hostBack()
  await idle()
  const claimId = (turnId: string) => evidenceId('turn', itemIdOf(turnId))
  const listOf = (turnId: string) => lists().find((list) => list.claim?.id === claimId(turnId))
  for (const turnId of ['turn-1', 'turn-2']) {
    expect(listOf(turnId)?.items[0]).toMatchObject({
      status: 'unavailable',
      reason: 'files_moved_on'
    })
    expect(listOf(turnId)?.claim?.warnings[0]).toMatchObject({
      item: 'check:unit',
      kind: 'unsupported',
      observed: [runId('check-1')]
    })
  }
  expect(listOf('turn-1')?.claim?.reported).toMatchObject([{ item: 'check:unit', said: 'passed' }])

  await run('check-3', 'turn-3')
  await turn('turn-3', 'completed')
  expect(claim().id).toBe(claimId('turn-3'))
  expect(kinds(claim())).toEqual(ALWAYS_OPEN)
  for (const turnId of ['turn-1', 'turn-2']) {
    const later = listOf(turnId)?.claim?.later
    expect(later?.findLast(({ item }) => item === 'check:unit')).toMatchObject({
      to: 'passed',
      evidence: [runId('check-3')]
    })
  }
})

it('does not let another passing test, the agent’s report or its words clear a warning', async () => {
  const { work, claim, append } = await openClaimingChat()
  await append('words', {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text: 'All tests pass.' }]
  })
  const id = await work({
    write: 'edited\n',
    commands: ['pnpm vitest run src/other.test.ts'],
    report: { state: 'completed', claim: 'passed' }
  })
  const said = evidenceId('report', itemIdOf('report-1'))
  expect(claim()).toMatchObject({
    reported: [{ item: 'check:unit', said: 'passed', evidence: said }],
    observed: [{ evidence: runId('call-1-0'), outcome: 'succeeded' }],
    trace: { state: 'off', evidence: [] }
  })
  expect(claim().warnings[0]).toEqual({
    item: 'check:unit',
    kind: 'missing',
    reported: [id, said],
    observed: [],
    verified: []
  })
})

it('ignores a report nobody was shown', async () => {
  const { work, claim } = await openClaimingChat()
  await work({ check: 'failed', write: 'broken\n', report: { state: 'failed', claim: 'passed' } })
  expect(claim().reported).toEqual([])
  expect(claim().warnings[0]).toMatchObject({
    kind: 'contradicted',
    verified: [runId('check-1')]
  })
})

it('knows a check by the ID the checklist gives it, as the report itself does', async () => {
  const { work, claim } = await openClaimingChat()
  await work({
    write: 'broken\n',
    check: 'failed',
    report: { state: 'completed', claim: 'failed', check: 'check:unit' }
  })
  expect(claim().reported).toMatchObject([{ item: 'check:unit', said: 'failed' }])
  expect(claim().warnings[0]).toMatchObject({ item: 'check:unit', kind: 'unsupported' })
})

it('takes a turn that was cut off for no claim', async () => {
  const { work, lists } = await openClaimingChat()
  await work({ write: 'broken\n', check: 'failed' }, 'interrupted')
  expect(lists().at(-1)?.items[0]).toMatchObject({ id: 'check:unit', status: 'failed' })
  expect(lists().map(({ claim }) => claim)).toEqual([undefined])
})

it('counts what an agent goes on with after a restart as work on the same request', async () => {
  const { work, claim, lists, append, restart } = await openClaimingChat()
  await work(
    {
      write: 'edited\n',
      check: 'completed',
      commands: ['pnpm vitest run src/other.test.ts'],
      report: { state: 'completed', claim: 'passed' }
    },
    'interrupted'
  )
  expect(lists().map((list) => list.claim)).toEqual([undefined])
  await restart()
  await append('user:turn-2', {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: AGENT_SESSION_RESTART_CONTINUATION_MESSAGE }]
  })
  const id = await work({ commands: [] })
  expect(claim()).toMatchObject({
    id,
    reported: [{ item: 'check:unit', said: 'passed' }],
    observed: [{ evidence: runId('call-1-0'), outcome: 'succeeded' }]
  })
  expect(kinds(claim())).toEqual(ALWAYS_OPEN)
})

it('adds what a GitLab pipeline says later to the claim', async () => {
  const { chat, work, claim, append, idle } = await openClaimingChat('git')
  await work({ write: 'edited\n', check: 'completed' })
  expect(kinds(claim())).toEqual(ALWAYS_OPEN)
  const commit = chat.commit()
  chat.world.ci = [ciCheck('ui 1')]
  const link = chatReviewLink('https://gitlab.com/acme/app/-/merge_requests/7')
  await append('opened', chatReviewNoticeBody({ kind: 'opened', review: link! }), 'turn-1')
  await idle()
  expect(kinds(claim())).toEqual(['check:speed unsupported'])
  expect(claim().later).toMatchObject([
    { item: 'check:ui', to: 'passed', evidence: [`ci:${commit.slice(0, 12)}:ui`] }
  ])
})

it('asks Observe again for a turn it had not recorded whole, and clears nothing with the answer', async () => {
  const recorded = { state: 'recorded' as const, evidence: ['event-1'] }
  let asked = 0
  const { work, claim } = await openClaimingChat('folder', {
    trace: async () => {
      asked += 1
      return asked < 3 ? { state: 'incomplete', evidence: [] } : recorded
    }
  })
  await work({ write: 'edited\n' })
  await vi.waitFor(() => expect(claim().trace).toEqual(recorded), 10_000)
  expect(kinds(claim())).toEqual(['check:unit missing', ...ALWAYS_OPEN])
})

it('forgets the claims of a chat with the chat', async () => {
  const { chat, work } = await openClaimingChat()
  const id = await work({ write: 'edited\n', check: 'completed' })
  await work({ write: 'edited again\n' })
  expect(chat.records.claimUpdates(CHAT, id)).toHaveLength(1)
  chat.records.forget(CHAT)
  expect(chat.records.newestClaim(CHAT)).toBeNull()
  expect(chat.records.claimUpdates(CHAT, id)).toEqual([])
})
