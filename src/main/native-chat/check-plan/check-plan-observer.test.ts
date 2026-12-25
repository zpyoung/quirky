import { afterEach, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalItemIdentity
} from '../../../shared/agent-session-journal-types'
import { agentJournalTurnBody } from '../../../shared/agent-session-turn-record'
import { VERIFICATION_CHECKS_PRESENTATION } from '../../../shared/verification-checklist'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import {
  closeProviderTimelineRigs,
  openProviderTimelineRig
} from '../agent-session-timeline/provider-timeline-assembler-test-support'
import {
  CHAT,
  LOGGER,
  openCheckPlanChat,
  removeCheckPlanChats
} from './check-plan-chat-test-support'
import { CheckPlanObserver } from './check-plan-observer'

afterEach(async () => {
  await closeProviderTimelineRigs()
  removeCheckPlanChats()
})

type StatusBody = Extract<AgentJournalItemBody, { kind: 'status' }>

const named = (name: string): AgentJournalItemIdentity => ({
  provider: 'quirky',
  clientMessageId: name
})

/** A chat whose journal tells an observer of every commit, as the host does. */
async function openObservedChat() {
  const chat = openCheckPlanChat('folder')
  const rig = await openProviderTimelineRig()
  let journal: AgentSessionJournal = rig.journal
  let observer: CheckPlanObserver
  const watch = () => {
    observer = new CheckPlanObserver({ service: chat.service, fence: () => 1, logger: LOGGER })
    const told = journal
    told.observeCommits(() => observer.observe(CHAT, told))
    observer.observe(CHAT, told)
    return observer.idle()
  }
  await watch()
  const append = async (
    name: string,
    body: AgentJournalItemBody,
    turnId?: string,
    agentId?: string
  ): Promise<void> => {
    await journal.appendItem(named(name), body, {
      fence: 1,
      turnScope: turnId
        ? { kind: 'turn', turnItemId: agentJournalItemKey(named(turnId)) }
        : AGENT_JOURNAL_THREAD_SCOPE,
      ...(agentId ? { agentId } : {})
    })
  }
  const turn = async (turnId: string, state: 'running' | 'completed') => {
    await append(
      turnId,
      agentJournalTurnBody({
        turnId,
        state,
        userItemId: 'user',
        startedAt: 1,
        ...(state === 'completed' ? { completedAt: 2, outcome: 'success' } : {})
      })
    )
    await observer.idle()
  }
  const run = async (name: string, turnId: string, agentId?: string) => {
    const call = {
      kind: 'tool-call',
      name: 'bash',
      input: { command: 'pnpm unit src/retry.ts' }
    } as const
    await append(name, { ...call, state: 'running' }, turnId, agentId)
    // The checklist waits for the run's starting files to be read.
    await chat.checklist()
    await append(name, { ...call, state: 'completed' }, turnId, agentId)
    await observer.idle()
  }
  const rows = (): StatusBody[] =>
    journal
      .snapshot()
      .items.flatMap(({ body }) =>
        body.kind === 'status' && body.presentation === VERIFICATION_CHECKS_PRESENTATION
          ? [body]
          : []
      )
  return {
    chat,
    turnEnded: () => observer.turnEnded(CHAT, 60_000),
    turn,
    run,
    rows,
    unit: () =>
      rows()
        .findLast(({ checklist }) => !checklist?.superseded)
        ?.checklist?.items.find(({ id }) => id === 'check:unit'),
    restart: async () => {
      journal = await rig.reopenJournal()
      chat.restart()
      await watch()
    }
  }
}

it('keeps one current checklist, in the turn that changed what it says', async () => {
  const { chat, turn, run, rows, unit } = await openObservedChat()
  await turn('turn-1', 'running')
  chat.write('src/retry.ts', 'edited\n')
  await turn('turn-1', 'completed')
  expect(unit()).toMatchObject({ status: 'unverified', reason: 'not_run' })

  await turn('turn-2', 'running')
  await run('call-1', 'turn-2')
  await turn('turn-2', 'completed')
  expect(unit()).toMatchObject({ status: 'passed' })

  await turn('turn-3', 'running')
  await turn('turn-3', 'completed')
  expect(rows().map(({ checklist }) => checklist?.superseded ?? false)).toEqual([true, false])

  chat.write('src/retry.ts', 'edited by a person\n')
  await turn('turn-4', 'running')
  expect(unit()).toMatchObject({ status: 'stale', reason: 'input_changed' })
  expect(rows().map(({ checklist }) => checklist?.superseded ?? false)).toEqual([true, true, false])
})

it('shows the same open checks after a restart, and writes nothing new', async () => {
  const { chat, turn, run, rows, restart } = await openObservedChat()
  await turn('turn-1', 'running')
  chat.write('src/retry.ts', 'edited\n')
  await run('call-1', 'turn-1')
  await turn('turn-1', 'completed')
  const before = rows()
  await restart()
  expect(rows()).toEqual(before)
  expect(await chat.openIds()).toEqual(['check:ui', 'check:speed'])
})

it('does not count a subagent’s run as the chat’s own', async () => {
  const { chat, turn, run, unit } = await openObservedChat()
  await turn('turn-1', 'running')
  chat.write('src/retry.ts', 'edited\n')
  await run('call-1', 'turn-1', 'subagent-1')
  await turn('turn-1', 'completed')
  expect(unit()).toMatchObject({ status: 'unverified', reason: 'not_run' })
})

it('lets a reader wait for the turn to end, so it can’t read a run that just ended as running', async () => {
  const { chat, turn, run, turnEnded } = await openObservedChat()
  await turnEnded()
  await turn('turn-1', 'running')
  chat.write('src/retry.ts', 'edited\n')
  const read = turnEnded().then(() => chat.items())
  await run('call-1', 'turn-1')
  await turn('turn-1', 'completed')
  await expect(read).resolves.toMatchObject({ 'check:unit': 'passed' })
})
