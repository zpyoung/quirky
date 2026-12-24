import type { Context } from '@quirky/plugin-sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { COMMIT, notesProject, REPO, SAVE_PATH } from '../notes-project-fixture'
import type { Change } from '../store/ownership-records'
import {
  advanceConsultations,
  openConsultation,
  OWNER_DEADLINE_MS,
  type ConsultationPorts
} from './consultation-flow'

const requirement: Change['requirements'][number] = {
  domain: 'notes',
  phase: 'diff',
  basis: 'b'.repeat(64),
  items: [
    { class: 'mechanism', mechanism: 'notes.save', paths: [SAVE_PATH], reasons: [], planned: false }
  ],
  conflicts: []
}
const change: Change = {
  id: 'change-1',
  title: 'Save faster',
  memberKey: REPO,
  workspaceId: 'worktree:tree-1',
  status: 'open',
  lead: { subject: 'claude', session: 'lead' },
  implementers: { sessions: ['lead'], domains: [] },
  planned: [],
  phase: 'diff',
  candidate: {
    base: COMMIT,
    head: COMMIT,
    tree: COMMIT,
    files: [{ path: SAVE_PATH, oid: COMMIT }]
  },
  unverified: null,
  requirements: [requirement],
  exceptions: [],
  authorizations: [],
  held: [],
  checks: { count: 1, milliseconds: 1 },
  assessment: null,
  createdAt: 0,
  updatedAt: 0
}

let now: number
let project: ReturnType<typeof notesProject>
/** Workstreams as its contract describes it: one decision for each operation ID. */
let filed: Map<string, string>
let escalated: string[]
let withdrawn: string[]
let loseReply: boolean
const launch = vi.fn<Context['sessions']['launch']>()

const ports = (): ConsultationPorts => ({
  now: () => now,
  sessions: { launch },
  client: {
    consult: async ({ operationId }) => {
      const decisionId = filed.get(operationId) ?? `dec-${filed.size + 1}`
      filed.set(operationId, decisionId)
      if (loseReply) {
        throw new Error('worker_restarted')
      }
      return { status: 'filed', operationId, decisionId, scopeId: 'ws-1' }
    },
    read: async () => new Map(),
    answer: async ({ operationId }) => ({ status: 'settled', operationId }),
    escalate: async ({ operationId, decisionId }) => {
      escalated.push(decisionId)
      return { status: 'escalated', operationId }
    },
    withdraw: async ({ operationId, decisionId }) => {
      withdrawn.push(decisionId)
      return { status: 'withdrawn', operationId }
    }
  }
})
const ask = () => {
  project.ledger.changes.put(change.id, change)
  return openConsultation(
    project.ledger,
    { change, requirement, agreed: [], answerBy: 'domain-owner', title: 'Save', body: 'Why?' },
    now
  )
}
const stored = () => project.ledger.consultations.list()

beforeEach(() => {
  now = 1000
  project = notesProject()
  filed = new Map()
  escalated = []
  withdrawn = []
  loseReply = false
  launch.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  project.db.close()
  vi.restoreAllMocks()
})

it('repeats a call whose reply was lost, and asks and wakes the owner only once', async () => {
  launch.mockResolvedValue({
    status: 'started',
    sessionId: 'owner-1',
    surface: 'chat',
    agent: 'claude',
    model: null,
    startedAt: '2026-12-24T09:00:00.000Z'
  })
  const asked = ask()
  loseReply = true
  await expect(advanceConsultations(project.ledger, ports())).rejects.toThrow('worker_restarted')
  expect(stored()).toMatchObject([{ state: 'filing', decisionId: null }])

  loseReply = false
  expect(ask().id).toBe(asked.id)
  await advanceConsultations(project.ledger, ports())
  await advanceConsultations(project.ledger, ports())
  expect([...filed]).toEqual([[`${asked.id}:file`, 'dec-1']])
  expect(stored()).toMatchObject([
    { state: 'waiting-owner', decisionId: 'dec-1', ownerSessionId: 'owner-1' }
  ])
  expect(launch).toHaveBeenCalledOnce()
})

it('withdraws a question whose reply was lost, but never files one just to withdraw it', async () => {
  const lost = ask()
  loseReply = true
  await expect(advanceConsultations(project.ledger, ports())).rejects.toThrow('worker_restarted')
  loseReply = false
  project.ledger.moveConsultation(lost, { state: 'withdrawing' })
  await advanceConsultations(project.ledger, ports())
  expect(withdrawn).toEqual(['dec-1'])

  project.ledger.moveConsultation(ask(), { state: 'withdrawing', blocked: 'not_enabled' })
  await advanceConsultations(project.ledger, ports())
  expect(filed.size).toBe(1)
  expect(stored().map(({ state }) => state)).toEqual(['withdrawn', 'withdrawn'])
})

it('still reaches a person on time when the owner agent never starts', async () => {
  launch.mockRejectedValue(new Error('host_unreachable'))
  const asked = ask()
  await advanceConsultations(project.ledger, ports())
  await advanceConsultations(project.ledger, ports())
  expect(new Set(launch.mock.calls.map(([request]) => request.operationId))).toEqual(
    new Set([`${asked.id}:wake`])
  )
  expect(escalated).toEqual([])

  now += OWNER_DEADLINE_MS
  await advanceConsultations(project.ledger, ports())
  expect(escalated).toEqual(['dec-1'])
  expect(stored()).toMatchObject([
    { state: 'waiting-person', answerBy: 'owner', escalation: 'no_answer', outcome: null }
  ])
})
