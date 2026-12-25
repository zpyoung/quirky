import { describe, expect, it } from 'vitest'
import { WorkstreamDecisions } from '../domain/workstream-decisions'
import { readScopeDecisionStatus } from '../providers/decision-status-provider'
import { fixture } from './workstream-job-fixture'

async function statusFixture() {
  const f = await fixture()
  const decisions = new WorkstreamDecisions(f.db, {})
  const file = async (correlationId: string, requestedBy: string) => {
    const filed = await decisions.requestDecision({
      operationId: correlationId,
      projectKey: f.projectKey,
      workstreamId: f.ws.id,
      question: `Question ${correlationId}`,
      correlationId,
      requestedBy
    })
    if (!filed.ok) {
      throw new Error(filed.reason)
    }
    return filed.decision
  }
  const read = (
    correlationIds: string[],
    consumer = 'quirky.pipelines',
    projectKey = f.projectKey
  ) => readScopeDecisionStatus(f.db, projectKey, consumer, { scopeId: f.ws.id, correlationIds })
  return { ...f, file, read }
}

describe('scope.decisionStatus', () => {
  it('reports only the caller’s own questions, and nothing of their content', async () => {
    const f = await statusFixture()
    const own = await f.file('corr_own', 'quirky.pipelines')
    await f.file('corr_other', 'coordinator')

    expect(f.read(['corr_own', 'corr_other', 'corr_unknown'])).toEqual({
      status: 'read',
      decisions: [
        {
          correlationId: 'corr_own',
          decisionId: own.id,
          lifecycleEpoch: f.ws.lifecycleEpoch,
          occurrence: 0,
          state: 'waiting-on-you',
          responder: 'owner',
          respondBy: null,
          delivery: null
        }
      ]
    })
  })

  it('refuses another plugin and another project', async () => {
    const f = await statusFixture()
    await f.file('corr_own', 'quirky.pipelines')

    expect(f.read(['corr_own'], 'lab.scope-consumer')).toEqual({
      status: 'unavailable',
      reason: 'scope_denied'
    })
    expect(f.read(['corr_own'], 'quirky.pipelines', 'folder:elsewhere')).toEqual({
      status: 'unavailable',
      reason: 'not_found'
    })
  })

  it.each([
    [{ approvalId: 'card', unsentReason: undefined }, 'sent'],
    [{ approvalId: null, unsentReason: 'refused' }, 'refused'],
    [{ approvalId: null, unsentReason: 'unreachable' }, 'unreachable']
  ] as const)('says whether the question reached the owner: %o', async (saved, delivery) => {
    const f = await statusFixture()
    await f.file('corr_own', 'quirky.pipelines')
    const ws = f.db.getWorkstream(f.projectKey, f.ws.id)!
    Object.assign(ws.decisions[0]!, saved)
    f.db.updateWorkstreamCas(ws, ws.revision)

    expect(f.read(['corr_own'])).toMatchObject({ decisions: [{ delivery }] })
  })

  it('leaves out an open question of a workstream that is closing', async () => {
    const f = await statusFixture()
    await f.file('corr_own', 'quirky.pipelines')
    const ws = f.db.getWorkstream(f.projectKey, f.ws.id)!
    ws.status = 'closing'
    f.db.updateWorkstreamCas(ws, ws.revision)

    expect(f.read(['corr_own'])).toEqual({ status: 'read', decisions: [] })
  })

  it.each([
    ['stopped', []],
    ['active', [expect.objectContaining({ responder: 'owner', respondBy: null })]]
  ] as const)(
    'holds back a question a partly failed close withdrew until the restart: %s',
    async (status, decisions) => {
      const f = await statusFixture()
      await f.file('corr_own', 'quirky.pipelines')
      const ws = f.db.getWorkstream(f.projectKey, f.ws.id)!
      ws.status = status
      Object.assign(ws.decisions[0]!, { state: 'awaiting-liaison', withdrawnByCloseAt: 1 })
      f.db.updateWorkstreamCas(ws, ws.revision)

      expect(f.read(['corr_own'])).toEqual({ status: 'read', decisions })
    }
  )
})
