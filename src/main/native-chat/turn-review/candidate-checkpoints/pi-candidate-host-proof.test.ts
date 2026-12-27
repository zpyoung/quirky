// Host proof on the production path: evidence as the check plan reports it, with the original
// run times the host observed, against durable objective rows on the real journal database.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { piCandidateObjectiveRevision } from '../../../../shared/pi-candidate-checkpoint'
import { digestOf } from '../../check-plan/check-policy'
import type { CheckEvidenceNow } from '../../check-plan/host-check-plan'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../agent-session-journal/journal-host-database-test-support'
import { PiCandidateCheckpointRecords } from './pi-candidate-checkpoint-records'
import { hostCandidateProof } from './pi-candidate-host-proof'

let state: string
let now: number

beforeEach(async () => {
  state = await mkdtemp(join(tmpdir(), 'quirky-host-proof-state-'))
  now = 1000
})
afterEach(async () => {
  closeTestJournalHostDatabases()
  await rm(state, { recursive: true, force: true })
})

const LEGACY = piCandidateObjectiveRevision()
const INPUT = 'tree-1'
const JUDGED = digestOf({ kind: 'git-worktree', base: null, head: INPUT, changes: 'clean' })

function rig(evidenceNow: (sessionId: string) => Promise<CheckEvidenceNow>) {
  const database = () => openTestJournalHostDatabase(state)
  const records = new PiCandidateCheckpointRecords(database, () => now)
  return {
    records,
    proof: (objectiveRevision: string) =>
      hostCandidateProof({
        checkPlan: { evidenceNow },
        records,
        workspace: async () => ({ id: 'workspace', folder: state }),
        sessionId: 'chat',
        input: INPUT,
        objectiveRevision
      })
  }
}

function evidenceOf(
  passedAt: Record<string, number>,
  ids: string[] = ['check:unit']
): CheckEvidenceNow {
  return {
    items: ids.map((id) => ({
      id,
      title: id,
      kind: 'tests',
      status: 'passed',
      reason: null,
      evidence: []
    })),
    passedAt,
    failures: {},
    input: JUDGED,
    claimed: []
  }
}

it('stamps proof with the oldest original run time, never the reading time', async () => {
  const { proof } = rig(async () =>
    evidenceOf({ 'check:unit': 5000, 'check:types': 3000 }, ['check:unit', 'check:types'])
  )
  await expect(proof(LEGACY)).resolves.toEqual({
    ref: `check-plan:${JUDGED}`,
    status: 'passed',
    input: INPUT,
    at: 3000
  })
})

it('refuses evidence gathered before the objective began, and accepts a rerun after it', async () => {
  let passedAt = 1000
  const { records, proof } = rig(async () => evidenceOf({ 'check:unit': passedAt }))
  now = 2000
  const advanced = records.candidateObjectives.addObjectiveIfCurrent(
    { sessionId: 'chat', workspaceId: 'workspace' },
    LEGACY,
    null
  )
  expect(advanced?.objectiveRevision).toBe('host-obj-1')
  // same tree, same passed check, merely re-read after the advance: not proof for this objective
  await expect(proof('host-obj-1')).resolves.toBeNull()
  passedAt = 2000
  await expect(proof('host-obj-1')).resolves.toMatchObject({ at: 2000 })
  passedAt = 3000
  await expect(proof('host-obj-1')).resolves.toMatchObject({ at: 3000 })
})

it('refuses when any required pass time is missing, and when the objective moves mid-read', async () => {
  const { records, proof } = rig(async () => evidenceOf({}))
  await expect(proof(LEGACY)).resolves.toBeNull()

  now = 2000
  records.candidateObjectives.addObjectiveIfCurrent(
    { sessionId: 'chat', workspaceId: 'workspace' },
    LEGACY,
    null
  )
  const moving = rig(async () => {
    records.candidateObjectives.addObjectiveIfCurrent(
      { sessionId: 'chat', workspaceId: 'workspace' },
      'host-obj-1',
      null
    )
    return evidenceOf({ 'check:unit': 3000 })
  })
  await expect(moving.proof('host-obj-1')).resolves.toBeNull()
})

it('refuses on a closed store instead of manufacturing the legacy objective', async () => {
  const database = openTestJournalHostDatabase(state)
  const closedRecords = new PiCandidateCheckpointRecords(
    () => database,
    () => now
  )
  database.close()
  await expect(
    hostCandidateProof({
      checkPlan: { evidenceNow: async () => evidenceOf({ 'check:unit': 3000 }) },
      records: closedRecords,
      workspace: async () => ({ id: 'workspace', folder: state }),
      sessionId: 'chat',
      input: INPUT,
      objectiveRevision: LEGACY
    })
  ).resolves.toBeNull()
})
