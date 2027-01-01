// A finished turn goes idle while CI runs; the result that lands later may wake it once, and
// only when it still belongs to that chat, that host, that commit and that request. Later
// phases trigger through the observer's recheck: an identical notice is deduped by verdict
// text upstream, so it cannot stage a second wake.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentJournalTurnBody } from '../../../shared/agent-session-turn-record'
import { chatReviewNoticeBody, type ChatReviewVerdict } from '../../../shared/native-chat-review'
import { closeProviderTimelineRigs } from '../agent-session-timeline/provider-timeline-assembler-test-support'
import { CHAT, ciCheck, removeCheckPlanChats, review } from './check-plan-chat-test-support'
import { itemIdOf, openObservedChat } from './observed-check-plan-chat-test-support'

afterEach(async () => {
  await closeProviderTimelineRigs()
  removeCheckPlanChats()
})

type Jobs = Parameters<typeof ciCheck>[1][]

type ResumeWith = { turnedOn?: boolean; crashUntilRestart?: boolean; held?: boolean; host?: string }

async function pushed(resumeWith?: ResumeWith) {
  const observed = await openObservedChat('git', undefined, resumeWith ?? {})
  const { chat, append, turn } = observed
  await turn('turn-1', 'running')
  chat.write('src/retry.ts', 'edited\n')
  const head = chat.commit()
  const ran = (jobs: Jobs) => {
    chat.world.ci = jobs.map((job, index) => ciCheck(`ui ${index}`, job))
  }
  const notice = (said: ChatReviewVerdict, at = head) =>
    append(
      'checks',
      chatReviewNoticeBody({ kind: 'checks', review: review(), head: at, verdict: said }),
      'turn-1'
    )
  return { ...observed, head, ran, notice }
}

const failed: Jobs = [{ conclusion: 'failure' }]
const pending: Jobs = [{ status: 'in_progress', conclusion: null }]
const passed: Jobs = [{}]

describe('resuming a chat from a late CI result', () => {
  it('sends the one correction when CI fails after the turn ended, and never again', async () => {
    const { chat, ran, notice, turn, sent, ui } = await pushed()
    ran(pending)
    await notice('failed')
    await turn('turn-1', 'completed')
    expect(ui()).toMatchObject({ status: 'pending' })
    expect(sent).toEqual([])

    ran(failed)
    await vi.waitFor(() => expect(sent).toHaveLength(1), 10_000)
    expect(sent[0]?.text).toContain('Rendered UI')
    expect(sent[0]?.clientOperationId).toMatch(/^\d{13}-[0-9a-f]{32}$/)
    expect(chat.records.corrections(CHAT)).toMatchObject([{ state: 'started' }])
    expect(chat.records.ciWatch(CHAT)).toMatchObject({ state: 'delivered', reason: null })

    await notice('failed')
    await vi.waitFor(() => expect(ui()).toMatchObject({ status: 'failed' }), 10_000)
    expect(sent).toHaveLength(1)
  })

  it('sends nothing more when the correction’s own push fails too', async () => {
    const { chat, append, ran, notice, turn, sent, recheck, idle } = await pushed()
    ran(failed)
    await notice('failed')
    await turn('turn-1', 'completed')
    await vi.waitFor(() => expect(sent).toHaveLength(1), 10_000)

    const correctionTurn = {
      turnId: 'turn-2',
      userItemId: itemIdOf(sent[0]?.clientOperationId ?? ''),
      startedAt: 1
    }
    await append('turn-2', agentJournalTurnBody({ ...correctionTurn, state: 'running' }))
    chat.write('src/retry.ts', 'corrected, and still wrong\n')
    const head = chat.commit()
    await notice('failed', head)
    await append(
      'turn-2',
      agentJournalTurnBody({
        ...correctionTurn,
        state: 'completed',
        completedAt: 2,
        outcome: 'success'
      })
    )
    recheck()
    await idle()
    await vi.waitFor(
      () => expect(chat.records.ciWatch(CHAT)).toMatchObject({ commit: head, reason: 'spent' }),
      10_000
    )
    expect(sent).toHaveLength(1)
    expect(chat.records.corrections(CHAT)).toHaveLength(1)
  })

  it('raced duplicate wakes still send only once', async () => {
    const { ran, notice, turn, sent } = await pushed()
    ran(failed)
    await Promise.all([notice('failed'), notice('failed'), notice('failed')])
    await turn('turn-1', 'completed')
    await vi.waitFor(() => expect(sent).toHaveLength(1), 10_000)
    expect(sent).toHaveLength(1)
  })

  it('a passing CI closes the watch without waking the chat', async () => {
    const { chat, ran, notice, turn, sent, ui } = await pushed()
    ran(passed)
    await notice('passed')
    await turn('turn-1', 'completed')
    expect(ui()).toMatchObject({ status: 'passed' })
    expect(sent).toEqual([])
    expect(chat.records.ciWatch(CHAT)).toMatchObject({ state: 'closed', reason: 'settled' })
  })

  it('CI being unavailable holds the watch; the later failure still resumes', async () => {
    const { chat, ran, notice, turn, sent, idle, recheck } = await pushed()
    chat.world.ci = []
    await notice('failed')
    await turn('turn-1', 'completed')
    await vi.waitFor(
      () => expect(chat.records.ciWatch(CHAT)).toMatchObject({ state: 'following' }),
      10_000
    )
    await idle()
    expect(sent).toEqual([])

    ran(failed)
    recheck()
    await vi.waitFor(() => expect(sent).toHaveLength(1), 10_000)
  })

  it('does nothing when check-correction is not turned on', async () => {
    const { chat, ran, notice, turn, sent, ui } = await pushed({ turnedOn: false })
    ran(failed)
    await notice('failed')
    await turn('turn-1', 'completed')
    expect(ui()).toMatchObject({ status: 'failed' })
    expect(sent).toEqual([])
    expect(chat.records.ciWatch(CHAT)).toBeNull()
  })

  it('preserves a stopped chat when the late result arrives', async () => {
    const { chat, ran, notice, turn, sent } = await pushed()
    ran(failed)
    await notice('failed')
    await turn('turn-1', 'interrupted')
    expect(sent).toEqual([])
    expect(chat.records.ciWatch(CHAT)).toBeNull()
  })

  it('ignores a failure for a superseded commit after a force push', async () => {
    const {
      chat,
      ran,
      notice,
      turn,
      sent,
      recheck,
      setHeld,
      idle,
      ui,
      head: oldHead
    } = await pushed({ held: true })
    ran(pending)
    await notice('failed')
    await turn('turn-1', 'completed')
    await idle()
    expect(sent).toEqual([])

    // The old commit fails on CI while the resume is held: still nothing is sent.
    ran(failed)
    await vi.waitFor(() => expect(ui()).toMatchObject({ status: 'failed' }), 10_000)
    expect(sent).toEqual([])
    expect(chat.records.ciWatch(CHAT)).toMatchObject({ commit: oldHead })

    chat.write('src/retry.ts', 'pushed again\n')
    const head = chat.commit()
    setHeld(false)
    recheck()
    await vi.waitFor(() => expect(sent).toHaveLength(1), 10_000)
    expect(chat.records.ciWatch(CHAT)).toMatchObject({ commit: head, state: 'delivered' })
  })

  it('local edits since the submitted commit supersede the result', async () => {
    const { chat, ran, notice, turn, sent, idle } = await pushed()
    chat.write('src/retry.ts', 'edited after the push\n')
    ran(failed)
    await notice('failed')
    await turn('turn-1', 'completed')
    await idle()
    expect(sent).toEqual([])
    expect(chat.records.corrections(CHAT)).toEqual([])
  })

  it('resends the claimed correction after a restart, under the same operation', async () => {
    const { chat, ran, notice, turn, sent, attempts, restart } = await pushed({
      crashUntilRestart: true
    })
    ran(failed)
    await notice('failed')
    await turn('turn-1', 'completed')
    await vi.waitFor(() => expect(attempts.length).toBeGreaterThan(0), 10_000)
    expect(sent).toEqual([])
    expect(chat.records.ciWatch(CHAT)).toMatchObject({ state: 'delivering' })

    await restart()
    await vi.waitFor(() => expect(sent).toHaveLength(1), 10_000)
    expect(
      attempts.every((attempt) => attempt.clientOperationId === sent[0]?.clientOperationId)
    ).toBe(true)
    expect(chat.records.corrections(CHAT)).toMatchObject([{ state: 'started' }])
    expect(chat.records.ciWatch(CHAT)).toMatchObject({ state: 'delivered' })
  })

  it('binds the watch to the run CI reported', async () => {
    const { chat, ran, notice, turn, sent, idle } = await pushed()
    ran([{ workflowRunId: 4242, checkRunId: 99, conclusion: 'failure' }])
    await notice('failed')
    await turn('turn-1', 'completed')
    await idle()
    expect(sent).toHaveLength(1)
    expect(chat.records.ciWatch(CHAT)?.checks).toMatchObject([
      { checkId: 'ui', runId: '4242', checkRunId: '99' }
    ])
    expect(chat.records.ciWatch(CHAT)).toMatchObject({ host: 'local' })
  })
})

describe('a held chat and a delivering watch', () => {
  it('stays held until the owner decision lands, then resumes once', async () => {
    const { ran, notice, turn, sent, setHeld, recheck, idle } = await pushed({ held: true })
    ran(failed)
    await notice('failed')
    await turn('turn-1', 'completed')
    await idle()
    expect(sent).toEqual([])

    setHeld(false)
    recheck()
    await vi.waitFor(() => expect(sent).toHaveLength(1), 10_000)
    expect(sent).toHaveLength(1)
  })

  it('only the current attempt continues after a rerun overtakes a held failure', async () => {
    const { chat, ran, notice, turn, sent, setHeld, recheck, idle } = await pushed({
      held: true
    })
    ran([{ workflowRunId: 99, checkRunId: 7, conclusion: 'failure' }])
    await notice('failed')
    await turn('turn-1', 'completed')
    await idle()
    expect(sent).toEqual([])

    ran([{ workflowRunId: 100, checkRunId: 8, status: 'in_progress', conclusion: null }])
    setHeld(false)
    recheck()
    await idle()
    expect(sent).toEqual([])

    ran([{ workflowRunId: 100, checkRunId: 8, conclusion: 'failure' }])
    recheck()
    await vi.waitFor(() => expect(sent).toHaveLength(1), 10_000)
    expect(chat.records.ciWatch(CHAT)?.checks).toMatchObject([
      { checkId: 'ui', runId: '100', checkRunId: '8' }
    ])
  })

  it('does not resend a claimed correction after the files were edited', async () => {
    const { chat, ran, notice, turn, sent, attempts, restart, idle } = await pushed({
      crashUntilRestart: true
    })
    ran(failed)
    await notice('failed')
    await turn('turn-1', 'completed')
    await vi.waitFor(() => expect(attempts.length).toBeGreaterThan(0), 10_000)
    expect(sent).toEqual([])
    expect(chat.records.ciWatch(CHAT)).toMatchObject({ state: 'delivering' })

    chat.write('src/retry.ts', 'edited after the claim\n')
    await restart()
    await idle()
    expect(sent).toEqual([])
    expect(chat.records.corrections(CHAT)).toMatchObject([{ state: 'claimed' }])
  })

  it('does not resend a claimed correction once another chat goes on with the request', async () => {
    const { chat, ran, notice, turn, sent, attempts, replace, restart } = await pushed({
      crashUntilRestart: true
    })
    ran(failed)
    await notice('failed')
    await turn('turn-1', 'completed')
    await vi.waitFor(() => expect(attempts.length).toBeGreaterThan(0), 10_000)

    replace('user:turn-1')
    await restart()
    await vi.waitFor(
      () => expect(chat.records.ciWatch(CHAT)).toMatchObject({ state: 'delivered' }),
      10_000
    )
    expect(sent).toEqual([])
    expect(chat.records.corrections(CHAT)).toMatchObject([{ state: 'not-continued' }])
  })

  it('supersedes the saved message when the same commit was rerun', async () => {
    const { chat, ran, notice, turn, sent, attempts, restart } = await pushed({
      crashUntilRestart: true
    })
    ran([{ workflowRunId: 99, checkRunId: 7, conclusion: 'failure' }])
    await notice('failed')
    await turn('turn-1', 'completed')
    await vi.waitFor(() => expect(attempts.length).toBeGreaterThan(0), 10_000)
    expect(sent).toEqual([])

    ran([{ workflowRunId: 100, checkRunId: 8, conclusion: 'failure' }])
    await restart()
    await vi.waitFor(
      () =>
        expect(chat.records.ciWatch(CHAT)).toMatchObject({
          state: 'delivered',
          reason: 'attempt_superseded'
        }),
      10_000
    )
    expect(sent).toEqual([])
    expect(chat.records.corrections(CHAT)).toMatchObject([{ state: 'not-continued' }])
  })
})

describe('a cached failure is not fresh evidence', () => {
  it('does not wake from a cached failure when the confirmation read finds CI unavailable', async () => {
    const { chat, ran, notice, turn, sent, setHeld, recheck, idle } = await pushed({
      held: true
    })
    ran(failed)
    await notice('failed')
    await turn('turn-1', 'completed')
    await idle()
    expect(sent).toEqual([])

    // The failure is cached; CI now cannot be read at all.
    chat.world.ci = []
    setHeld(false)
    recheck()
    await idle()
    expect(sent).toEqual([])
    expect(chat.records.ciWatch(CHAT)).toMatchObject({ state: 'following' })

    ran(failed)
    recheck()
    await vi.waitFor(() => expect(sent).toHaveLength(1), 10_000)
  })

  it('waits out an unavailable confirmation on the delivering path after a restart', async () => {
    const { chat, ran, notice, turn, sent, attempts, restart, idle, recheck } = await pushed({
      crashUntilRestart: true
    })
    ran(failed)
    await notice('failed')
    await turn('turn-1', 'completed')
    await vi.waitFor(() => expect(attempts.length).toBeGreaterThan(0), 10_000)
    expect(chat.records.ciWatch(CHAT)).toMatchObject({ state: 'delivering' })

    chat.world.ci = []
    await restart()
    await idle()
    expect(sent).toEqual([])
    expect(chat.records.ciWatch(CHAT)).toMatchObject({ state: 'delivering' })

    ran(failed)
    recheck()
    await vi.waitFor(() => expect(sent).toHaveLength(1), 10_000)
    expect(chat.records.ciWatch(CHAT)).toMatchObject({ state: 'delivered' })
  })
})

describe('a remote host chat resumed after the desktop was closed', () => {
  it('replays the late failure after a restart and sends exactly once', async () => {
    const { chat, ran, notice, turn, sent, hostGone, restart, idle } = await pushed({
      host: 'remote-owner-1'
    })
    ran(pending)
    await notice('failed')
    await turn('turn-1', 'completed')
    await idle()
    expect(sent).toEqual([])
    expect(chat.records.ciWatch(CHAT)).toMatchObject({
      host: 'remote-owner-1',
      state: 'following'
    })

    hostGone()
    ran(failed)
    await restart()
    await notice('failed')
    await vi.waitFor(() => expect(sent).toHaveLength(1), 10_000)
    expect(sent).toHaveLength(1)
    expect(chat.records.corrections(CHAT)).toMatchObject([{ state: 'started' }])
    expect(chat.records.ciWatch(CHAT)).toMatchObject({
      host: 'remote-owner-1',
      state: 'delivered'
    })

    await notice('failed')
    await idle()
    expect(sent).toHaveLength(1)
    expect(chat.records.corrections(CHAT)).toHaveLength(1)
  })

  it('a local pass and duplicate stale wakes after a force push spend only on the current attempt', async () => {
    const { chat, ran, notice, turn, sent, recheck, idle, ui, head: firstHead } = await pushed()
    ran(passed)
    await notice('passed')
    await turn('turn-1', 'completed')
    await vi.waitFor(() => expect(ui()).toMatchObject({ status: 'passed' }), 10_000)
    expect(chat.records.ciWatch(CHAT)).toMatchObject({ state: 'closed', reason: 'settled' })

    chat.write('src/retry.ts', 'pushed again\n')
    const head = chat.commit()
    ran(pending)
    await Promise.all([notice('failed', firstHead), notice('failed', firstHead)])
    recheck()
    await idle()
    expect(sent).toEqual([])

    ran(failed)
    recheck()
    await vi.waitFor(() => expect(sent).toHaveLength(1), 10_000)
    expect(chat.records.ciWatch(CHAT)).toMatchObject({ commit: head, state: 'delivered' })
    expect(chat.records.corrections(CHAT)).toHaveLength(1)

    await notice('failed', firstHead)
    await idle()
    expect(sent).toHaveLength(1)
  })
})
