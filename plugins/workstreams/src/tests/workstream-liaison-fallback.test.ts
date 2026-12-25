import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkstreamDecisions } from '../domain/workstream-decisions'
import { LIAISON_ROUTING_POLICY, type DecisionFloor } from '../domain/workstream-types'
import { OwnerApprovalBrokerFake } from './owner-approval-broker-fake'
import { fixture } from './workstream-job-fixture'

const START = Date.UTC(2026, 11, 1, 10)

async function liaisonFixture({ session = true, rule = true } = {}) {
  const f = await fixture()
  const broker = new OwnerApprovalBrokerFake()
  f.submit.mockImplementation(broker.submit)
  f.withdraw.mockImplementation(broker.withdraw)
  f.changes.mockImplementation(broker.changes)
  const ws = f.db.getWorkstream(f.projectKey, f.ws.id)!
  ws.liaisonEnabled = true
  ws.liaisonSessionId = session ? 'liaison-session' : null
  f.db.updateWorkstreamCas(ws, ws.revision)
  const decisions = new WorkstreamDecisions(f.db, { ownerApprovals: f.context.ownerApprovals })
  const added = rule
    ? decisions.addRule({
        projectKey: f.projectKey,
        workstreamId: ws.id,
        text: 'Compare matching weekdays.',
        actor: 'owner'
      })
    : null
  const file = async (floor: DecisionFloor | null = null) => {
    const filed = await decisions.requestDecision({
      operationId: 'question',
      projectKey: f.projectKey,
      workstreamId: ws.id,
      question: 'What should the week page compare?',
      floor,
      requestedBy: 'coordinator'
    })
    if (!filed.ok) {
      throw new Error(filed.reason)
    }
    return filed.decision
  }
  const current = () => f.db.getWorkstream(f.projectKey, ws.id)!
  const fallbacks = () =>
    current().activity.filter((entry) =>
      entry.summary.startsWith(LIAISON_ROUTING_POLICY.fallbackToOwnerNotice)
    )
  const ruleId = added?.ok ? added.rule.id : null
  return { ...f, broker, decisions, file, current, fallbacks, ruleId }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: START })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('liaison fallback', () => {
  it.each([{ session: false }, { rule: false }])(
    'asks the owner at once when the liaison cannot answer: %o',
    async (missing) => {
      const f = await liaisonFixture(missing)
      expect(await f.file()).toMatchObject({ state: 'waiting-on-you' })
      expect(f.broker.shown).toHaveLength(1)
    }
  )

  it('keeps a floor with the owner', async () => {
    const f = await liaisonFixture()
    expect(await f.file('scope-change')).toMatchObject({ state: 'waiting-on-you' })
  })

  it('leaves the question with the liaison until the limit, then files one card', async () => {
    const f = await liaisonFixture()
    const { id } = await f.file()

    vi.setSystemTime(START + LIAISON_ROUTING_POLICY.ownerFallbackMs - 1)
    await f.tick()
    expect(f.current().decisions).toMatchObject([{ state: 'awaiting-liaison' }])
    expect(f.broker.shown).toEqual([])

    vi.setSystemTime(START + LIAISON_ROUTING_POLICY.ownerFallbackMs)
    await f.tick()
    await f.tick()
    f.broker.restart()
    await f.tick()

    expect(f.current().decisions).toMatchObject([{ state: 'waiting-on-you' }])
    // the restarted host is asked again, once, under the same correlation id
    expect(f.broker.shown).toEqual([id, id])
    expect(f.fallbacks()).toHaveLength(1)
  })

  it('files no card for a question the liaison settled in time', async () => {
    const f = await liaisonFixture()
    const { id } = await f.file()
    await f.decisions.settleDecision({
      projectKey: f.projectKey,
      workstreamId: f.ws.id,
      decisionId: id,
      text: 'Matching weekdays',
      actor: 'liaison',
      role: 'liaison',
      precedentId: f.ruleId
    })

    vi.setSystemTime(START + LIAISON_ROUTING_POLICY.ownerFallbackMs)
    await f.tick()

    expect(f.broker.shown).toEqual([])
    expect(f.fallbacks()).toEqual([])
  })

  it('records a refused question once and sends it when the grant returns', async () => {
    const f = await liaisonFixture()
    const { id } = await f.file()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const catalog = f.context.projects.catalog
    f.broker.revoked = true
    vi.setSystemTime(START + LIAISON_ROUTING_POLICY.ownerFallbackMs)
    await f.tick()
    await f.tick()
    await f.tick()
    expect(f.fallbacks()).toHaveLength(1)
    expect(f.submit).toHaveBeenCalledTimes(1)

    f.context.projects.catalog = async () => ({ ...(await catalog()), approved: [] })
    await f.tick()
    f.context.projects.catalog = catalog
    f.broker.revoked = false
    await f.tick()

    expect(f.broker.shown).toEqual([id])
    expect(f.fallbacks()).toHaveLength(1)
    log.mockRestore()
  })

  it('records a paired desktop as a paired device', async () => {
    const f = await liaisonFixture({ session: false })
    const { id } = await f.file()
    const appended = vi.spyOn(f.db, 'appendScopeEvent')

    await f.decisions.settleDecision({
      projectKey: f.projectKey,
      workstreamId: f.ws.id,
      decisionId: id,
      text: 'Matching weekdays',
      actor: 'paired-desktop',
      role: 'owner'
    })

    expect(appended.mock.lastCall?.[2]).toMatchObject({ settledBy: 'paired-device' })
  })
})
