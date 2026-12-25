import { expect, it, vi } from 'vitest'
import {
  getLatestAttempts,
  getLatestEscalations
} from '../../../src/shared/fork-heimdall/ledger-queries'
import { bootHeimdallHost, heimdallWorld } from './heimdall-recovery-world'
import { recordObservation } from './recovery-observation'

// The kernel's host probes Electron for power events, which plain Node does not have.
vi.mock('electron', () => ({}))

it.each(['question', 'escalation'] as const)(
  'still raises a worker %s when the host exits while saving it',
  async (type) => {
    const world = await heimdallWorld()
    const first = bootHeimdallHost(world)
    const watcherId = await first.enroll()
    await first.service.reconcileForTesting(watcherId)
    const [attempt] = getLatestAttempts(world.ledgerStore.read(watcherId))
    const runId = world.enrollments.list()[0]?.orchestrationRunId
    const db = world.orchestration.db
    const dispatchId = attempt?.dispatchId ?? ''
    const message =
      type === 'question'
        ? db.createQuestion({
            runId: runId ?? '',
            dispatchId,
            askerHandle: 'term_worker',
            question: 'main or the release branch?'
          }).message
        : db.insertMessage({
            runId: runId ?? '',
            from: 'term_worker',
            to: `run:${runId}`,
            type,
            subject: 'Stuck',
            body: 'the release branch is missing',
            payload: JSON.stringify({ dispatchId })
          })

    // The message is saved in two writes; the host exits between them.
    const append = world.ledgerStore.append.bind(world.ledgerStore)
    let writes = 0
    const exit = vi.spyOn(world.ledgerStore, 'append').mockImplementation((entry, options) => {
      const aboutTheMessage =
        (entry.kind === 'evidence' && entry.source?.messageId === message.id) ||
        (entry.kind === 'escalation' && entry.escalationId.includes(message.id))
      if (aboutTheMessage && ++writes > 1) {
        throw new Error('host exited')
      }
      return append(entry, options)
    })
    await first.service.reconcileForTesting(watcherId)
    expect(writes).toBeGreaterThan(1)
    await first.service.stopForShutdown()
    exit.mockRestore()

    const restarted = bootHeimdallHost(world)
    await restarted.service.reconcileForTesting(watcherId)
    await restarted.service.reconcileForTesting(watcherId)

    const raised = getLatestEscalations(world.ledgerStore.read(watcherId)).filter(
      (entry) => entry.escalationKind === `worker-${type}`
    )
    expect(raised).toEqual([expect.objectContaining({ status: 'open' })])
    expect([world.sessionsStarted(), world.promptsDelivered()]).toEqual([1, 1])
    recordObservation({
      request: `Heimdall worker ${type}`,
      owner: 'folder workspace',
      exit: `host exits between the two writes that save the ${type}`,
      lost: 'host',
      outcome: `the ${type} is raised after the restart`,
      counters: {
        sessionsStarted: world.sessionsStarted(),
        promptsDelivered: world.promptsDelivered()
      }
    })
  }
)

it('does not raise an answered worker question again when its message is read twice', async () => {
  const world = await heimdallWorld()
  const host = bootHeimdallHost(world)
  const watcherId = await host.enroll()
  await host.service.reconcileForTesting(watcherId)
  const [attempt] = getLatestAttempts(world.ledgerStore.read(watcherId))
  const { message } = world.orchestration.db.createQuestion({
    runId: world.enrollments.list()[0]?.orchestrationRunId ?? '',
    dispatchId: attempt?.dispatchId ?? '',
    askerHandle: 'term_worker',
    question: 'main or the release branch?'
  })

  const append = world.ledgerStore.append.bind(world.ledgerStore)
  const failing = vi.spyOn(world.ledgerStore, 'append').mockImplementation((entry, options) => {
    if (entry.kind === 'evidence' && entry.source?.messageId === message.id) {
      throw new Error('database is locked')
    }
    return append(entry, options)
  })
  await host.service.reconcileForTesting(watcherId)
  expect(failing).toHaveBeenCalled()
  failing.mockRestore()

  const [entry] = (await host.service.fleet()).entries
  const answered = await host.service.command({
    target: entry.target,
    expectedOwner: entry.ownerFence,
    command: { kind: 'answer-question', messageId: message.id, body: 'main' }
  })
  expect(answered).toMatchObject({ status: 'applied' })
  await host.service.reconcileForTesting(watcherId)

  const { entries } = world.ledgerStore.read(watcherId)
  expect(
    entries.some((saved) => saved.kind === 'evidence' && saved.source?.messageId === message.id)
  ).toBe(true)
  const statuses = entries.flatMap((saved) =>
    saved.kind === 'escalation' && saved.escalationKind === 'worker-question' ? [saved.status] : []
  )
  expect(statuses).toEqual(['open', 'resolved'])
  expect(world.enrollments.list()[0]?.enabled).toBe(true)
})
