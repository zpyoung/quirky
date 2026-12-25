import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkstreamDecisions } from '../domain/workstream-decisions'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { WorkstreamsConsultationProvider } from '../providers/consultation-provider'
import { WorkstreamsDb } from '../store/workstreams-db'
import { OwnerApprovalBrokerFake } from './owner-approval-broker-fake'

const PROJECT = 'project:p1'
const OWNERSHIP = 'quirky.ownership'
const question = {
  operationId: 'ask-1',
  workspaceId: 'worktree:wt-1',
  correlationId: 'consult-1',
  domain: 'issues',
  answerBy: 'domain-owner',
  title: 'Panel edit',
  body: 'Is the new column fine?',
  options: [
    { id: 'approve', label: 'Approve' },
    { id: 'hold', label: 'Hold' }
  ]
}

let db: WorkstreamsDb
let decisions: WorkstreamDecisions
let provider: WorkstreamsConsultationProvider
beforeEach(async () => {
  db = new WorkstreamsDb(':memory:')
  decisions = new WorkstreamDecisions(db, {})
  provider = new WorkstreamsConsultationProvider(db, decisions)
  const created = await new WorkstreamLifecycle(db, {}).create({
    operationId: 'create-1',
    projectKey: PROJECT,
    name: 'Panel',
    // A liaison must not answer for a domain owner.
    liaisonEnabled: true,
    launchOrchestrator: false,
    attachedWorkspaces: [
      {
        workspaceId: 'worktree:wt-1',
        hostId: 'local',
        repoId: 'r1',
        label: 'repo',
        isFolder: false
      }
    ]
  })
  expect(created.status).toBe('created')
})
afterEach(() => db.close())

async function file() {
  const filed = await provider.consult(PROJECT, OWNERSHIP, question)
  if (filed.status !== 'filed') {
    throw new Error(filed.reason)
  }
  return filed
}
const stateOf = (decisionId: string, consumer = OWNERSHIP) =>
  provider.read(PROJECT, consumer, { decisionIds: [decisionId] }).consultations[0]

it('files one question for a retried call and lets only its domain answer', async () => {
  const { decisionId, scopeId } = await file()
  expect(await file()).toMatchObject({ decisionId })
  expect(stateOf(decisionId)).toMatchObject({ state: 'awaiting-domain-owner', settledBy: null })
  expect(stateOf(decisionId, 'lab.scope-consumer')).toMatchObject({ state: 'missing' })

  const settle = { projectKey: PROJECT, workstreamId: scopeId, decisionId, optionId: 'approve' }
  expect(
    await decisions.settleDecision({ ...settle, actor: 'liaison', role: 'liaison' })
  ).toMatchObject({ ok: false, code: 'owner_required' })
  expect(
    await decisions.passToOwner({
      operationId: 'pass-1',
      projectKey: PROJECT,
      workstreamId: scopeId,
      decisionId,
      role: 'liaison'
    })
  ).toMatchObject({ ok: false, code: 'owner_required' })
  expect(stateOf(decisionId)).toMatchObject({ state: 'awaiting-domain-owner' })
  const answer = { decisionId, optionId: 'approve', text: null }
  expect(
    await provider.answer(PROJECT, OWNERSHIP, {
      ...answer,
      operationId: 'answer-0',
      domain: 'pipelines'
    })
  ).toMatchObject({ status: 'refused', code: 'owner_required' })
  expect(
    await provider.answer(PROJECT, OWNERSHIP, {
      ...answer,
      operationId: 'answer-1',
      domain: 'issues'
    })
  ).toMatchObject({ status: 'settled' })
  expect(stateOf(decisionId)).toMatchObject({
    state: 'settled',
    optionId: 'approve',
    settledBy: 'domain-owner',
    actor: 'domain-owner:issues'
  })
})

it('asks neither a running liaison nor you while a domain owner has not answered', async () => {
  const send = vi.fn(async () => ({ status: 'sent' as const }))
  const broker = new OwnerApprovalBrokerFake()
  let now = Date.now()
  decisions = new WorkstreamDecisions(db, { ownerApprovals: broker, sessions: { send } }, () => now)
  provider = new WorkstreamsConsultationProvider(db, decisions)
  const [ws] = db.listWorkstreams(PROJECT, { includeRestricted: true })
  if (!ws) {
    throw new Error('no workstream')
  }
  ws.liaisonSessionId = 'liaison'
  db.updateWorkstreamCas(ws, ws.revision)

  const { decisionId } = await file()
  await decisions.dispatchOpenQuestions(PROJECT)
  now += 24 * 60 * 60_000
  await decisions.dispatchOpenQuestions(PROJECT)
  expect(send).not.toHaveBeenCalled()
  expect(broker.shown).toEqual([])
  expect(stateOf(decisionId)).toMatchObject({ state: 'awaiting-domain-owner' })
})

it('settles an answer sent twice before its first reply', async () => {
  const { decisionId } = await file()
  const answer = () =>
    provider.answer(PROJECT, OWNERSHIP, {
      operationId: 'answer-1',
      decisionId,
      domain: 'issues',
      optionId: 'approve',
      text: null
    })
  expect(await Promise.all([answer(), answer()])).toEqual([
    { status: 'settled', operationId: 'answer-1' },
    { status: 'settled', operationId: 'answer-1' }
  ])
})

it('keeps a question for you once it is escalated, whatever the agent answers later', async () => {
  const { decisionId, scopeId } = await file()
  expect(
    await provider.escalate(PROJECT, OWNERSHIP, {
      operationId: 'escalate-1',
      decisionId,
      title: 'Panel edit',
      body: 'The owner did not answer.',
      options: question.options
    })
  ).toMatchObject({ status: 'escalated' })
  expect(
    await provider.answer(PROJECT, OWNERSHIP, {
      operationId: 'late',
      decisionId,
      domain: 'issues',
      optionId: 'approve',
      text: null
    })
  ).toMatchObject({ status: 'refused' })
  await decisions.settleDecision({
    projectKey: PROJECT,
    workstreamId: scopeId,
    decisionId,
    optionId: 'hold',
    actor: 'owner',
    role: 'owner'
  })
  expect(stateOf(decisionId)).toMatchObject({
    state: 'settled',
    optionId: 'hold',
    settledBy: 'owner'
  })
})

it('withdraws a question that no longer applies, and files none without a workstream', async () => {
  const { decisionId } = await file()
  const withdraw = { operationId: 'withdraw-1', decisionId, reason: 'The change moved on.' }
  expect(await provider.withdraw(PROJECT, OWNERSHIP, withdraw)).toMatchObject({
    status: 'withdrawn'
  })
  expect(stateOf(decisionId)).toMatchObject({ state: 'withdrawn' })
  expect(
    await provider.consult(PROJECT, OWNERSHIP, {
      ...question,
      operationId: 'ask-2',
      workspaceId: 'worktree:nobody'
    })
  ).toMatchObject({ status: 'refused', code: 'not_in_workstream' })
})
