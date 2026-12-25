import { afterEach, expect, it, vi } from 'vitest'
import type { CompletionClaim } from '../../../shared/verification-checklist'
import { closeProviderTimelineRigs } from '../agent-session-timeline/provider-timeline-assembler-test-support'
import { CHAT, removeCheckPlanChats } from './check-plan-chat-test-support'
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
        report?: { state: 'completed' | 'failed'; claim: string }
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
            input: { data: { checks: [{ id: 'unit', claim: report.claim }] } },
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
  const { work, claim, lists, restart } = await openClaimingChat()
  const id = await work({ write: 'edited\n', check: 'completed' })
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
  expect(lists()[1]?.claim?.later.at(-1)).toMatchObject({
    from: 'stale',
    to: 'passed',
    evidence: [runId('check-3')]
  })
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

it('takes a turn that was cut off for no claim', async () => {
  const { work, lists } = await openClaimingChat()
  await work({ write: 'broken\n', check: 'failed' }, 'interrupted')
  expect(lists().at(-1)?.items[0]).toMatchObject({ id: 'check:unit', status: 'failed' })
  expect(lists().map(({ claim }) => claim)).toEqual([undefined])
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
