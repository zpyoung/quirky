import type { Context } from '@quirky/plugin-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkstreamCoordination } from '../domain/workstream-coordination'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { publishWorkstreamUpdates } from '../domain/workstream-updates'
import { WorkstreamsDb } from '../store/workstreams-db'

let db: WorkstreamsDb
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-12-23T18:00:00Z').getTime())
  db = new WorkstreamsDb(':memory:')
})
afterEach(() => {
  db.close()
  vi.restoreAllMocks()
})

function inbox() {
  const submit = vi.fn<Context['ownerApprovals']['submit']>(async (input) => ({
    status: 'pending',
    approvalId: 'approval-1',
    correlationId: input.correlationId
  }))
  return {
    contracts: { 'ownerApprovals.updates': 1 },
    ownerApprovals: {
      submit,
      changes: vi.fn(),
      withdraw: vi.fn<Context['ownerApprovals']['withdraw']>(async () => ({ withdrawn: true }))
    }
  }
}

async function reportedWork(
  projectKey = 'folder:digest',
  name = 'Days waiting for me',
  reportedAt = Date.now()
) {
  const result = await new WorkstreamLifecycle(db, {}).create({
    operationId: `create:${name}`,
    projectKey,
    name,
    launchOrchestrator: false
  })
  if (result.status !== 'created') {
    throw new Error(result.reason)
  }
  const input = {
    projectKey,
    workstreamId: result.workstream.id,
    stand: 'Service PR #16 and web PR #15 merged after independent review.',
    next: 'Open the digest waiting list to see the oldest pull requests first.',
    risks: 'The running digest must be restarted before trying it.',
    reason: 'Both repositories finished',
    actor: 'orchestrator'
  }
  const saved = new WorkstreamCoordination(db, {}, () => reportedAt).setSummary(input)
  if (!saved.ok) {
    throw new Error(saved.reason)
  }
  return { input, workstream: saved.workstream }
}

describe('Workstream summary updates', () => {
  it('delivers a two-repo result and next step without a blocking question or inferred completion', async () => {
    const context = inbox()
    const { input, workstream } = await reportedWork()
    await publishWorkstreamUpdates(context, db, input.projectKey)
    expect(context.ownerApprovals.submit).toHaveBeenCalledExactlyOnceWith({
      operationId: `summary:${workstream.id}:1`,
      correlationId: `summary:${workstream.id}:1`,
      projectKey: input.projectKey,
      informational: true,
      question: `${workstream.name}\n\nReported: ${input.stand}\n\nNext: ${input.next}\n\nRisks: ${input.risks}`
    })
    expect(db.getWorkstream(input.projectKey, workstream.id)).toEqual(workstream)

    await publishWorkstreamUpdates(context, db, input.projectKey)
    expect(context.ownerApprovals.submit).toHaveBeenCalledTimes(1)
    new WorkstreamCoordination(db, {}).setSummary({
      ...input,
      stand: 'The digest is running with both changes.',
      risks: null
    })
    await publishWorkstreamUpdates(context, db, input.projectKey)
    expect(context.ownerApprovals.submit).toHaveBeenCalledTimes(2)
    expect(context.ownerApprovals.withdraw).toHaveBeenCalledExactlyOnceWith({
      projectKey: input.projectKey,
      correlationId: `summary:${workstream.id}:1`
    })
    expect(db.getReceipt(input.projectKey, `summary:${workstream.id}:2`)).not.toBeNull()
    expect(context.ownerApprovals.submit.mock.lastCall?.[0].question).toContain(
      'Reported: The digest is running with both changes.'
    )
  })

  it.each(['active', 'archived'] as const)(
    'skips old summaries on %s workstreams while delivering fresh reports, including the 24-hour boundary',
    async (status) => {
      const context = inbox()
      const projectKey = 'folder:digest'
      const day = 24 * 60 * 60 * 1000
      const old = await reportedWork(projectKey, 'Old result', Date.now() - day - 1)
      old.workstream.status = status
      expect(db.updateWorkstreamCas(old.workstream, old.workstream.revision)).toBe(true)
      const boundary = await reportedWork(projectKey, 'Yesterday', Date.now() - day)
      const fresh = await reportedWork(projectKey, 'Fresh result')

      await publishWorkstreamUpdates(context, db, projectKey)
      const delivered = context.ownerApprovals.submit.mock.calls.map(([input]) => input.operationId)
      expect(delivered).toEqual(
        expect.arrayContaining([
          `summary:${boundary.workstream.id}:1`,
          `summary:${fresh.workstream.id}:1`
        ])
      )
      expect(delivered).toHaveLength(2)
      expect(db.getReceipt(projectKey, `summary:${old.workstream.id}:1`)).toBeNull()
      await publishWorkstreamUpdates(context, db, projectKey)
      expect(context.ownerApprovals.submit).toHaveBeenCalledTimes(2)
    }
  )

  it('withdraws the last delivered version even when intermediate summaries were never sent', async () => {
    const context = inbox()
    const { input, workstream } = await reportedWork()
    await publishWorkstreamUpdates(context, db, input.projectKey)
    const coordination = new WorkstreamCoordination(db, {})
    coordination.setSummary({ ...input, stand: 'The servers are restarting.' })
    coordination.setSummary({ ...input, stand: 'Both changes are ready to try.' })

    await publishWorkstreamUpdates(context, db, input.projectKey)
    expect(context.ownerApprovals.withdraw).toHaveBeenCalledExactlyOnceWith({
      projectKey: input.projectKey,
      correlationId: `summary:${workstream.id}:1`
    })
    expect(context.ownerApprovals.submit.mock.lastCall?.[0]).toMatchObject({
      operationId: `summary:${workstream.id}:3`,
      question: expect.stringContaining('Both changes are ready to try.')
    })
    expect(db.getReceipt(input.projectKey, `summary:${workstream.id}:2`)).toBeNull()
    expect(db.getReceipt(input.projectKey, `summary:${workstream.id}:3`)).not.toBeNull()
    await publishWorkstreamUpdates(context, db, input.projectKey)
    expect(context.ownerApprovals.submit).toHaveBeenCalledTimes(2)
    expect(context.ownerApprovals.withdraw).toHaveBeenCalledTimes(1)
  })

  it('retries a failed withdrawal before publishing a replacement', async () => {
    const context = inbox()
    const { input, workstream } = await reportedWork()
    await publishWorkstreamUpdates(context, db, input.projectKey)
    new WorkstreamCoordination(db, {}).setSummary({
      ...input,
      stand: 'Both changes are ready to try.'
    })
    context.ownerApprovals.withdraw.mockRejectedValueOnce(new Error('temporarily unavailable'))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await publishWorkstreamUpdates(context, db, input.projectKey)
    expect(context.ownerApprovals.submit).toHaveBeenCalledTimes(1)
    expect(db.getReceipt(input.projectKey, `summary:${workstream.id}:2`)).toBeNull()
    await publishWorkstreamUpdates(context, db, input.projectKey)
    expect(context.ownerApprovals.withdraw).toHaveBeenCalledTimes(2)
    expect(context.ownerApprovals.submit).toHaveBeenCalledTimes(2)
    expect(db.getReceipt(input.projectKey, `summary:${workstream.id}:2`)).not.toBeNull()
  })

  it('ignores invalid and future report times without stopping other reports', async () => {
    const context = inbox()
    const projectKey = 'folder:digest'
    await reportedWork(projectKey, 'Invalid date', 8.64e15 + 1)
    const invalid = await reportedWork(projectKey, 'Non-finite date')
    if (!invalid.workstream.summary) {
      throw new Error('Expected a reported summary')
    }
    invalid.workstream.summary.updatedAt = Number.NaN
    expect(db.updateWorkstreamCas(invalid.workstream, invalid.workstream.revision)).toBe(true)
    await reportedWork(projectKey, 'Future date', Date.now() + 1)
    const fresh = await reportedWork(projectKey, 'Fresh result')

    await publishWorkstreamUpdates(context, db, projectKey)
    expect(context.ownerApprovals.submit).toHaveBeenCalledTimes(1)
    expect(context.ownerApprovals.submit.mock.lastCall?.[0].operationId).toBe(
      `summary:${fresh.workstream.id}:1`
    )
  })

  it('retries failed delivery while allowing other workstreams to report', async () => {
    const context = inbox()
    const first = await reportedWork()
    const second = await reportedWork(first.input.projectKey, 'Snooze a change')
    context.ownerApprovals.submit.mockRejectedValueOnce(new Error('owner_approvals_unavailable'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await publishWorkstreamUpdates(context, db, first.input.projectKey)
      expect(context.ownerApprovals.submit).toHaveBeenCalledTimes(2)
      const failed = context.ownerApprovals.submit.mock.calls[0]?.[0]
      const delivered = context.ownerApprovals.submit.mock.calls[1]?.[0]
      if (!failed || !delivered) {
        throw new Error('Expected both delivery attempts')
      }
      expect(db.getReceipt(first.input.projectKey, failed.operationId)).toBeNull()
      expect(db.getReceipt(first.input.projectKey, delivered.operationId)).not.toBeNull()
      await publishWorkstreamUpdates(context, db, first.input.projectKey)
      expect(context.ownerApprovals.submit).toHaveBeenCalledTimes(3)
      expect(context.ownerApprovals.submit.mock.lastCall?.[0]).toEqual(failed)
      expect(db.listWorkstreams(first.input.projectKey)).toHaveLength(2)
      expect(second.workstream.summary?.version).toBe(1)
    } finally {
      error.mockRestore()
    }
  })

  it('names the job first and says when it reported, for a host that can show the time', async () => {
    const context = {
      ...inbox(),
      contracts: { 'ownerApprovals.updates': 1, 'ownerApprovals.occurredAt': 1 }
    }
    const yesterday = Date.now() - 20 * 60 * 60 * 1000
    const { input } = await reportedWork(
      'folder:digest',
      'WRK3-3: Copy a week of the digest as Markdown',
      yesterday
    )
    await reportedWork(input.projectKey, 'Notes on changes', yesterday + 60_000)

    await publishWorkstreamUpdates(context, db, input.projectKey)
    const sent = context.ownerApprovals.submit.mock.calls.map(([request]) => request)
    expect(sent).toHaveLength(2)
    expect(sent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          question: expect.stringMatching(/^WRK3-3: Copy a week of the digest as Markdown\n\n/),
          occurredAt: yesterday
        }),
        expect.objectContaining({
          question: expect.stringMatching(/^Notes on changes\n\n/),
          occurredAt: yesterday + 60_000
        })
      ])
    )

    const olderHost = inbox()
    await reportedWork(input.projectKey, 'Days waiting for me', yesterday)
    await publishWorkstreamUpdates(olderHost, db, input.projectKey)
    expect(olderHost.ownerApprovals.submit).toHaveBeenCalledTimes(1)
    expect(olderHost.ownerApprovals.submit.mock.lastCall?.[0]).not.toHaveProperty('occurredAt')
  })

  it('does not turn updates into questions on an older host, and preserves reports for a capable host', async () => {
    const context = inbox()
    const { input } = await reportedWork()
    await publishWorkstreamUpdates({ ...context, contracts: {} }, db, input.projectKey)
    expect(context.ownerApprovals.submit).not.toHaveBeenCalled()
    await publishWorkstreamUpdates(context, db, input.projectKey)
    expect(context.ownerApprovals.submit).toHaveBeenCalledTimes(1)
  })

  it('delivers an archived result without replaying it after the workstream is reopened', async () => {
    const context = inbox()
    const { input, workstream } = await reportedWork()
    workstream.status = 'archived'
    workstream.archivedAt = Date.now()
    db.updateWorkstreamCas(workstream, workstream.revision)
    await publishWorkstreamUpdates(context, db, input.projectKey)
    expect(context.ownerApprovals.submit).toHaveBeenCalledTimes(1)
    const reopened = await new WorkstreamLifecycle(db, {}).reopen(input)
    expect(reopened).toMatchObject({ ok: true })
    await publishWorkstreamUpdates(context, db, input.projectKey)
    expect(context.ownerApprovals.submit).toHaveBeenCalledTimes(1)
  })

  it('only publishes the requested project and bounds long reports to the inbox contract', async () => {
    const context = inbox()
    const { input } = await reportedWork()
    await reportedWork('project:other', 'Other project')
    new WorkstreamCoordination(db, {}).setSummary({
      ...input,
      stand: 'Reported result '.repeat(1000),
      next: 'Try it '.repeat(1000),
      risks: 'Caveat '.repeat(1000)
    })
    await publishWorkstreamUpdates(context, db, input.projectKey)
    expect(context.ownerApprovals.submit).toHaveBeenCalledTimes(1)
    const request = context.ownerApprovals.submit.mock.lastCall?.[0]
    expect(request?.question.length).toBeLessThanOrEqual(2000)
    expect(request?.question).toContain('Next: Try it')
    expect(request?.question).toContain('Risks: Caveat')
    expect(request?.projectKey).toBe(input.projectKey)
  })
})
