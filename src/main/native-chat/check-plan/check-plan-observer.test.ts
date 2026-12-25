import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalItemIdentity
} from '../../../shared/agent-session-journal-types'
import { agentJournalTurnBody } from '../../../shared/agent-session-turn-record'
import {
  chatReviewLink,
  chatReviewNoticeBody,
  type ChatReviewVerdict
} from '../../../shared/native-chat-review'
import { VERIFICATION_CHECKS_PRESENTATION } from '../../../shared/verification-checklist'
import { claudeBackgroundTaskBody } from '../../claude/claude-background-task-row-journal'
import {
  finalizeClaudeBackgroundTaskRow,
  newClaudeBackgroundTaskRow
} from '../../claude/claude-background-task-row-lifecycle'
import { claudeToolBody } from '../../claude/claude-structured-item-translation'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import {
  closeProviderTimelineRigs,
  openProviderTimelineRig
} from '../agent-session-timeline/provider-timeline-assembler-test-support'
import {
  CHAT,
  ciCheck,
  LOGGER,
  openCheckPlanChat,
  removeCheckPlanChats,
  review
} from './check-plan-chat-test-support'
import { CheckCorrections } from './check-corrections'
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
async function openObservedChat(kind: 'git' | 'folder' = 'folder') {
  const chat = openCheckPlanChat(kind)
  const rig = await openProviderTimelineRig()
  let journal: AgentSessionJournal = rig.journal
  let observer: CheckPlanObserver
  let corrections: CheckCorrections
  let hostGone = false
  const watch = () => {
    corrections = new CheckCorrections({
      records: chat.records,
      judge: (sessionId) => chat.service.judge(sessionId),
      directory: async () => chat.directory,
      journal: () => journal,
      now: () => 2
    })
    observer = new CheckPlanObserver({
      service: chat.service,
      withOutcome: (sessionId, checklist) => corrections.withOutcome(sessionId, checklist),
      fence: () => 1,
      logger: LOGGER,
      ciPollMs: 20
    })
    const told = journal
    told.observeCommits(() => {
      if (!hostGone) {
        observer.observe(CHAT, told)
      }
    })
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
  const turn = async (turnId: string, state: 'running' | 'completed' | 'interrupted') => {
    await append(
      turnId,
      agentJournalTurnBody({
        turnId,
        state,
        userItemId: `user:${turnId}`,
        startedAt: 1,
        ...(state === 'running' ? {} : { completedAt: 2, outcome: 'success' })
      })
    )
    await observer.idle()
  }
  const run = async (
    name: string,
    turnId: string,
    agentId?: string,
    state: 'completed' | 'failed' = 'completed'
  ) => {
    const call = {
      kind: 'tool-call',
      name: 'bash',
      input: { command: 'pnpm unit src/retry.ts' }
    } as const
    await append(name, { ...call, state: 'running' }, turnId, agentId)
    // The checklist waits for the run's starting files to be read.
    await chat.checklist()
    await append(name, { ...call, state }, turnId, agentId)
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
  const statusOf = (id: string) =>
    rows()
      .findLast(({ checklist }) => !checklist?.superseded)
      ?.checklist?.items.find((item) => item.id === id)
  return {
    chat,
    append,
    idle: () => observer.idle(),
    turnEnded: () => observer.turnEnded(CHAT, 60_000),
    turn,
    run,
    rows,
    /** The run's one correction, which reached the model. */
    correct: async (turnId: string) => {
      const { operationId } = await corrections.decide(CHAT, {
        source: 'run-end',
        turnId,
        calls: [],
        stop: new AbortController().signal,
        messageTakenAt: null,
        messageWaiting: () => false
      })
      if (operationId === null || !corrections.settle(CHAT, operationId, 'started')) {
        throw new Error('no correction started')
      }
      observer.recheck(CHAT)
      await observer.idle()
      return operationId
    },
    unit: () => statusOf('check:unit'),
    ui: () => statusOf('check:ui'),
    /** What the journal is told from here on, no host sees. */
    hostGone: () => {
      hostGone = true
    },
    restart: async () => {
      hostGone = false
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

it('says how a correction went once its turn ends, and keeps saying it until the checks change', async () => {
  const { chat, turn, run, rows, unit, correct, restart } = await openObservedChat()
  await turn('turn-1', 'running')
  chat.write('src/retry.ts', 'broken\n')
  await run('call-1', 'turn-1', undefined, 'failed')
  const operationId = await correct('turn-1')
  expect(unit()).toMatchObject({ status: 'pending', reason: 'being_corrected' })
  chat.write('src/retry.ts', 'fixed\n')
  await run('call-2', 'turn-1')
  expect(unit()).toMatchObject({ status: 'pending', reason: 'being_corrected' })
  chat.write('src/retry.ts', 'broken again\n')
  await run('call-3', 'turn-1', undefined, 'failed')
  expect(rows().map(({ checklist }) => checklist?.correction)).not.toContainEqual(expect.anything())

  await turn('turn-1', 'completed')
  const [row, ...others] = rows()
  expect(others).toEqual([])
  expect(row?.checklist?.correction).toEqual({
    operationId,
    remaining: 0,
    outcome: 'failed',
    reason: null
  })
  expect(row?.text).toContain('still fail after one automatic correction')

  await turn('turn-2', 'running')
  await turn('turn-2', 'completed')
  await restart()
  expect(rows()).toEqual([row])

  chat.write('src/retry.ts', 'edited by a person\n')
  await turn('turn-3', 'running')
  await turn('turn-3', 'completed')
  expect(rows().map(({ checklist }) => checklist?.correction?.outcome)).toEqual([
    'failed',
    undefined
  ])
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

it('ends a run whose host went away, though no checklist had been written yet', async () => {
  const { chat, append, turn, unit, hostGone, restart } = await openObservedChat()
  const call = {
    kind: 'tool-call',
    name: 'bash',
    input: { command: 'pnpm unit src/retry.ts' }
  } as const
  await turn('turn-1', 'running')
  chat.write('src/retry.ts', 'edited\n')
  await append('call-1', { ...call, state: 'running' }, 'turn-1')
  await expect(chat.items()).resolves.toMatchObject({ 'check:unit': 'pending' })
  hostGone()
  await append('call-1', { ...call, state: 'failed', endedAs: 'interrupted' }, 'turn-1')
  await turn('turn-1', 'interrupted')

  await restart()
  await turn('turn-2', 'running')
  await turn('turn-2', 'completed')
  expect(unit()).toMatchObject({ status: 'canceled', reason: 'host_restarted' })
})

describe('a check the agent leaves running in the background', () => {
  const answered = async (
    input: Record<string, unknown>,
    output: string,
    task: 'with its row' | 'without a row' = 'with its row'
  ) => {
    const observed = await openObservedChat()
    const { chat, append, turn } = observed
    const tool = {
      id: 'toolu_1',
      name: 'Bash',
      input: { command: 'pnpm unit src/retry.ts', ...input }
    }
    const row = newClaudeBackgroundTaskRow(
      'shell-1',
      { tool_use_id: 'toolu_1', description: 'Unit tests', task_type: 'local_bash' },
      1,
      1
    )
    await turn('turn-1', 'running')
    chat.write('src/retry.ts', 'edited\n')
    await append('call-1', claudeToolBody({ tool }), 'turn-1')
    await chat.checklist()
    if (task === 'with its row') {
      await append('task-1', claudeBackgroundTaskBody(row.block), 'turn-1')
    }
    await append(
      'call-1',
      claudeToolBody({ tool, result: { toolUseId: 'toolu_1', output, failed: false } }),
      'turn-1'
    )
    await turn('turn-1', 'completed')
    return {
      ...observed,
      end: async (status: string, summary: string) => {
        finalizeClaudeBackgroundTaskRow(row, { tool_use_id: 'toolu_1', status, summary }, 2)
        await append('task-1', claudeBackgroundTaskBody(row.block), 'turn-1')
        await observed.idle()
      }
    }
  }
  const LAUNCHED = 'Command running in background with ID: shell-1.'

  it.each([
    ['completed', 'completed (exit code 0)', { status: 'passed', reason: null }],
    ['failed', 'failed with exit code 1', { status: 'failed', reason: null }],
    ['failed', 'failed with exit code 75', { status: 'unavailable', reason: 'lock_busy' }],
    ['stopped', 'was stopped', { status: 'canceled', reason: null }]
  ])('is still running until its task has %s: %s', async (status, how, expected) => {
    const { unit, end } = await answered({ run_in_background: true }, LAUNCHED)
    expect(unit()).toMatchObject({ status: 'pending' })
    await end(status, `Background command "Unit tests" ${how}`)
    expect(unit()).toMatchObject(expected)
  })

  it('counts the same when a person moved it there', async () => {
    const { unit, end } = await answered(
      {},
      'Command was manually backgrounded by user with ID: shell-1. Output is being written to: out'
    )
    expect(unit()).toMatchObject({ status: 'pending' })
    await end('failed', 'Background command "Unit tests" failed with exit code 1')
    expect(unit()).toMatchObject({ status: 'failed' })
  })

  it.each([
    ['asked for', { run_in_background: true }, LAUNCHED],
    ['moved', {}, 'Command was moved to the background (ID: shell-1) after running for 120s.']
  ])('has no known end once its turn is over, when no row follows it (%s)', async (...how) => {
    const [, input, output] = how
    const { unit } = await answered(input, output, 'without a row')
    expect(unit()).toMatchObject({ status: 'unavailable', reason: 'ending_unknown' })
  })
})

describe('the CI of the commit a chat is on', () => {
  const pushed = async (jobs: Parameters<typeof ciCheck>[1][], verdict: ChatReviewVerdict) => {
    const observed = await openObservedChat('git')
    const { chat, append, turn } = observed
    await turn('turn-1', 'running')
    chat.write('src/retry.ts', 'edited\n')
    const head = chat.commit()
    const ran = (each: typeof jobs) => {
      chat.world.ci = each.map((job, index) => ciCheck(`ui ${index}`, job))
    }
    const notice = (said: ChatReviewVerdict) =>
      append(
        'checks',
        chatReviewNoticeBody({ kind: 'checks', review: review(), head, verdict: said }),
        'turn-1'
      )
    ran(jobs)
    await notice(verdict)
    await turn('turn-1', 'completed')
    return { ...observed, ran, notice }
  }

  it('is read until a job that was still running ends, with nothing new in the chat', async () => {
    const { ui, ran } = await pushed([{}, { status: 'in_progress', conclusion: null }], 'failed')
    expect(ui()).toMatchObject({ status: 'pending' })
    ran([{}, {}])
    await vi.waitFor(() => expect(ui()).toMatchObject({ status: 'passed' }), 10_000)
  })

  it('is read again at the next turn after a rerun', async () => {
    const { ui, ran, turn } = await pushed([{ conclusion: 'failure' }], 'failed')
    expect(ui()).toMatchObject({ status: 'failed' })
    ran([{}])
    await turn('turn-2', 'running')
    await turn('turn-2', 'completed')
    expect(ui()).toMatchObject({ status: 'passed' })
  })

  it('is read again when its notice says something new', async () => {
    const { ui, ran, notice, idle } = await pushed([{ conclusion: 'failure' }], 'failed')
    ran([{}])
    await notice('passed')
    await idle()
    expect(ui()).toMatchObject({ status: 'passed' })
  })

  it('is read again when the chat is reopened after it failed', async () => {
    const { ui, ran, restart } = await pushed([{ conclusion: 'failure' }], 'failed')
    ran([{}])
    await restart()
    expect(ui()).toMatchObject({ status: 'passed' })
  })

  it('is read for a GitLab merge request, whose row names no commit', async () => {
    const { chat, append, turn, ui } = await openObservedChat('git')
    await turn('turn-1', 'running')
    chat.write('src/retry.ts', 'edited\n')
    chat.commit()
    chat.world.ci = [ciCheck('ui 1')]
    const link = chatReviewLink('https://gitlab.com/acme/app/-/merge_requests/7')
    if (!link) {
      throw new Error('not a GitLab link')
    }
    await append('opened', chatReviewNoticeBody({ kind: 'opened', review: link }), 'turn-1')
    await turn('turn-1', 'completed')
    expect(ui()).toMatchObject({ status: 'passed' })
  })
})
