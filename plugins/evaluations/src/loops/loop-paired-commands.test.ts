import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { DeliveryOutcomeFixture, OUTCOME_RULE } from '../contracts/delivery-outcome-fixture'
import { smallCase } from '../contracts/dataset-fixture'
import { CaseStore } from '../dataset/case-store'
import { EvaluatorVault } from '../dataset/evaluator-vault'
import { FamilyPartitions } from '../dataset/family-partitions'
import { openAttemptFolders, openFolders } from '../experiments/attempt-folders'
import type { RecordedStore } from '../experiments/attempt-recording'
import { EvaluationsDb } from '../store/evaluations-db'
import { recordTaskFamily } from '../proposals/task-families'
import evaluations from '../worker'
import { StoredLoops } from './loop-store'
import { recordedStoreFor } from './loop-paired-commands'
import { loopFindWork, type LoopPairedRun } from './loop-paired-run'
import { FixtureLoopHistory } from './loop-scenario.fixture'

const PROJECT = 'project:shop'
const DAY = 86_400_000
const { contributes } = z
  .object({ contributes: z.object({ commands: z.array(z.object({ id: z.string() })) }) })
  .parse(JSON.parse(readFileSync(resolve(import.meta.dirname, '../../quirky-plugin.json'), 'utf8')))

const CONDITIONS = {
  objective: 'complete',
  agent: 'claude',
  model: 'model-a',
  judge: null,
  taskClass: 'bug-fix',
  risk: 'low'
}
const LIMITS = {
  currency: 'USD',
  costMicros: 5_000_000,
  activeMs: 3_600_000,
  trialTimeoutMs: 1_800_000,
  maximumRepairs: 0
}

let profile: string
let delivery: DeliveryOutcomeFixture
let host: FixtureLoopHistory
let invoke: Awaited<ReturnType<typeof preparePlugin>>
const secretStore = new Map<string, string>()
const workingSecrets = {
  get: async (key: string) => ({ value: secretStore.get(key) ?? null }),
  set: async (key: string, value: string) => {
    secretStore.set(key, value)
    return { ok: true as const }
  },
  delete: async (key: string) => {
    secretStore.delete(key)
    return { ok: true as const }
  }
}

const contextAs = (approved: readonly string[] | (() => readonly string[]) = [PROJECT]) => {
  const approvedNow = typeof approved === 'function' ? approved : () => approved
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands need only these host capabilities.
  return {
    invocation: { subject: 'owner', projectKeys: [PROJECT], kind: 'desktop' },
    profile: { directory: async () => ({ path: profile, generation: 'current' }) },
    projects: {
      catalog: async () => ({ approved: [...approvedNow()], projects: [], folders: [] })
    },
    jobs: { checkpoint: async () => ({ ok: true }) },
    secrets: workingSecrets,
    requests: {
      send: async () => ({ available: false, reason: 'not_installed' })
    },
    loopHistory: host
  } as unknown as Context
}
const desktop = () => contextAs()

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-08-01T12:00:00.000Z') })
  secretStore.clear()
  profile = mkdtempSync(join(tmpdir(), 'evaluations-loop-paired-'))
  delivery = new DeliveryOutcomeFixture(profile, {
    ...OUTCOME_RULE,
    requireChecks: false,
    requireReview: false
  })
  host = new FixtureLoopHistory()
  invoke = await preparePlugin(
    evaluations,
    contributes.commands.map(({ id }) => id),
    ['pullRequest.observed']
  )
})
afterEach(() => {
  evaluations.dispose?.()
  delivery.close()
  vi.useRealTimers()
  rmSync(profile, { recursive: true, force: true })
})

const act = (input: object, context = desktop()) =>
  invoke('loops.act', context, { projectKey: PROJECT, ...input })

const sessionPolicyOf = (sessionPolicy: string) => ({
  preset: 'until-done',
  sessionPolicy,
  handoff: null,
  advice: null,
  pacing: 'on-idle',
  asksBeforeNext: false,
  checkpointRecovery: null,
  limits: ['iterations'],
  agents: null,
  race: null,
  asksBeforeReset: false,
  edited: false
})

const addIssue = (id: string) =>
  delivery.ledger.write(() =>
    delivery.ledger.addIssue({ namespace: 'linear', id, uid: null }, Date.now())
  )

function deliver(issue: string) {
  delivery.clock = Date.now()
  delivery.say(issue, 'delivered')
  delivery.passDays(8)
  delivery.say(issue, 'follow-up-clear')
  vi.setSystemTime(delivery.clock)
}

const caseWithCohort = (
  label: 'defect' | 'clean-control',
  family = 'fixone',
  checkName = 'right'
) => {
  const value = smallCase(family, label, 7)
  return {
    ...value,
    facts: { ...value.facts, taskClass: 'bug-fix' as const, risk: 'low' as const },
    answers: {
      ...value.answers,
      checks: [checkName],
      defects: value.answers.defects.map((defect) => ({
        ...defect,
        failsChecks: [checkName]
      })),
      tests: value.answers.tests.map((test) => ({
        ...test,
        text: test.text.replaceAll('right', checkName)
      }))
    }
  }
}

/** Seeds one admitted defect and clean control and freezes them into validation. */
async function seedDataset() {
  const db = new EvaluationsDb(profile)
  try {
    const vault = await EvaluatorVault.create(workingSecrets, false)
    const cases = new CaseStore(db, vault, PROJECT)
    const admit = (label: 'defect' | 'clean-control', family = 'fixone', checkName = 'right') => {
      const added = cases.add(caseWithCohort(label, family, checkName), { by: 'owner' })
      cases.saveChecks(
        added.caseKey,
        added.revision,
        [{ part: 'base', passed: true, detail: 'rebuilt' }],
        'owner'
      )
      cases.review(added.caseKey, added.revision, 'admitted', 'owner', 'Read it.')
      return added.caseKey
    }
    const defect = admit('defect')
    const control = admit('clean-control', 'fixone', 'clean')
    // Same-cohort holdout canary: its check name and case identity must never
    // reach the pinned candidate, the run, the panel or the comparison.
    const holdout = admit('defect', 'holdone', 'canary-secret')
    new FamilyPartitions(cases, vault).freeze({ fixone: 'validation', holdone: 'holdout' }, 'owner')
    return { defect, control, holdout }
  } finally {
    db.close()
  }
}

const reasonsOf = (raw: unknown): string[] =>
  z
    .object({ reasons: z.array(z.object({ code: z.string() })).optional() })
    .parse(raw)
    .reasons?.map(({ code }) => code) ?? []

it('prepares, runs paired attempts, scores them and derives a nonacting comparison', async () => {
  const seeded: { name: string; issue: string; failed: boolean }[] = []
  for (const [name, policy, failed] of [
    ...Array.from({ length: 20 }, (_, index) => [`fresh-${index}`, 'fresh', false] as const),
    ...Array.from({ length: 20 }, (_, index) => [`same-${index}`, 'continue', true] as const)
  ]) {
    host.add(name, { policy: sessionPolicyOf(policy) })
    const issue = `SHOP-${name}`
    const issueKey = addIssue(issue)
    expect(
      recordTaskFamily(delivery.db, PROJECT, [issueKey], { kind: 'user', id: 'owner' }, Date.now())
    ).toMatchObject({ ok: true })
    delivery.say(issue, 'task-class', 'bug-fix')
    delivery.say(issue, 'risk', 'low')
    seeded.push({ name, issue, failed })
  }
  await act({ action: 'read-now' })
  for (const { name, issue } of seeded) {
    expect(await act({ action: 'link', loopId: name, issue, note: 'This loop did it.' })).toEqual({
      ok: true
    })
  }
  for (const { issue, failed } of seeded) {
    const deliveredAt = Date.now()
    deliver(issue)
    if (failed) {
      delivery.clock = Date.now() + 30 * DAY
      vi.setSystemTime(delivery.clock)
      delivery.say(issue, 'regression', 'found', deliveredAt + 2 * DAY)
    }
  }
  await act({ action: 'read-now' })
  const recommendationRaw: unknown = await act({
    action: 'recommend-policy',
    conditions: CONDITIONS
  })
  const recommendation = z
    .object({
      ok: z.literal(true),
      recommendation: z.object({
        policyDigest: z.string(),
        alternatives: z.array(z.object({ policyDigest: z.string() }))
      })
    })
    .parse(recommendationRaw).recommendation
  const [baseline] = recommendation.alternatives
  if (!baseline) {
    throw new Error('expected a baseline alternative')
  }
  const { defect, control, holdout } = await seedDataset()
  const expiresAt = Date.now() + DAY
  const prepared = z
    .object({
      ok: z.literal(true),
      candidate: z.object({
        isActive: z.literal(false),
        dataset: z.object({ freezeId: z.string() }),
        cases: z.array(z.object({ caseKey: z.string() }))
      }),
      candidateDigest: z.string()
    })
    .parse(
      await act({
        action: 'prepare-loop-candidate',
        conditions: CONDITIONS,
        policyDigest: recommendation.policyDigest,
        baselinePolicyDigest: baseline.policyDigest,
        minimumUnits: 1,
        limits: LIMITS,
        reviewerDecisionId: 'owner-review-1',
        approvalExpiresAt: expiresAt
      })
    )
  // Holdout isolation: the same-cohort holdout canary (its case key and its
  // private check name) is absent from the pinned candidate and its digest
  // input; only the two validation cases, with their own differing checks,
  // are pinned, and no check names are stored or returned at all.
  expect(JSON.stringify(prepared)).not.toContain('canary-secret')
  expect(JSON.stringify(prepared)).not.toContain(holdout)
  expect(prepared.candidate.cases.map((item) => item.caseKey).sort()).toEqual(
    [defect, control].sort()
  )
  const started = z
    .object({ ok: z.literal(true), run: z.object({ runId: z.string() }) })
    .parse(
      await act({ action: 'start-loop-paired-run', candidateDigest: prepared.candidateDigest })
    )
  const runId = started.run.runId
  expect(
    reasonsOf(
      await act({ action: 'start-loop-paired-run', candidateDigest: prepared.candidateDigest })
    )
  ).toContain('loop_run_already_open')

  const opened = z
    .object({
      ok: z.literal(true),
      folders: z.array(
        z.object({
          workspaceId: z.string(),
          arm: z.string(),
          caseKey: z.string().nullable(),
          path: z.string().nullable()
        })
      )
    })
    .parse(await act({ action: 'open-loop-attempt', runId }))
  expect(opened.folders).toHaveLength(4)
  const abandoned = opened.folders.find(
    (folder) => folder.arm === 'baseline' && folder.caseKey === defect
  )
  if (!abandoned) {
    throw new Error('expected a baseline defect folder')
  }
  expect(
    await act({ action: 'abandon-loop-attempt', runId, workspaceId: abandoned.workspaceId })
  ).toEqual({ ok: true })
  // A folder taken under a different run is refused, never sealed into this one.
  const remaining = opened.folders.filter((folder) => folder.workspaceId !== abandoned.workspaceId)
  expect(
    reasonsOf(
      await act({
        action: 'take-loop-attempt',
        runId: 'looprun-elsewhere',
        workspaceId: remaining[0]?.workspaceId ?? 'missing',
        ended: 'answered',
        durationMs: null,
        spendMicros: null,
        isNewSession: true
      })
    )
  ).toContain('loop_run_unknown')
  for (const folder of remaining) {
    if (!folder.path) {
      throw new Error('folder without path')
    }
    const right = folder.arm === 'candidate' || folder.caseKey !== defect
    writeFileSync(join(folder.path, 'answer.js'), `export const fixone = () => ${right ? 7 : 8}\n`)
    expect(
      await act({
        action: 'take-loop-attempt',
        runId,
        workspaceId: folder.workspaceId,
        ended: 'answered',
        durationMs: 1200,
        spendMicros: 100,
        isNewSession: folder.arm === 'candidate'
      })
    ).toEqual({ ok: true })
  }
  expect(await act({ action: 'score-loop-paired-run', runId })).toMatchObject({
    ok: true,
    scored: 3
  })
  // An edited arm setup snapshot refuses derivation until the pinned run is restored.
  {
    const db = new EvaluationsDb(profile)
    let originalRun!: LoopPairedRun
    try {
      const loops = new StoredLoops(db, PROJECT)
      const stored = loops.pairedRuns().find((item) => item.runId === runId)
      if (!stored) {
        throw new Error('expected the stored run')
      }
      originalRun = stored
      loops.savePairedRun(
        {
          ...stored,
          arms: { ...stored.arms, baseline: { ...stored.arms.baseline, steps: ['bogus'] } }
        },
        Date.now()
      )
    } finally {
      db.close()
    }
    expect(reasonsOf(await act({ action: 'derive-loop-comparison', runId }))).toContain(
      'loop_arm_setup_unavailable'
    )
    const db2 = new EvaluationsDb(profile)
    try {
      new StoredLoops(db2, PROJECT).savePairedRun(originalRun, Date.now())
    } finally {
      db2.close()
    }
  }
  const derivedRaw: unknown = await act({ action: 'derive-loop-comparison', runId })
  const derived = z
    .object({
      ok: z.literal(true),
      comparison: z.object({
        derivedAt: z.number(),
        isActive: z.literal(false),
        summary: z.object({
          plannedPairs: z.number(),
          completePairs: z.number(),
          omittedPairs: z.number(),
          candidatePassed: z.number(),
          baselinePassed: z.number()
        })
      })
    })
    .parse(derivedRaw)
  const derivedJson = JSON.stringify(derivedRaw)
  expect(derivedJson).not.toContain('canary-secret')
  expect(derivedJson).not.toContain(holdout)
  expect(derivedJson).not.toContain('"right"')
  expect(derivedJson).not.toContain('"clean"')
  expect(derived.comparison.summary).toMatchObject({
    plannedPairs: 2,
    completePairs: 1,
    omittedPairs: 1,
    candidatePassed: 1,
    baselinePassed: 1
  })

  // Derivation is idempotent: the closed comparison is returned as-is, never
  // recomputed or replaced, and scoring it again is refused as new work.
  const derivedAgain = z
    .object({ ok: z.literal(true), comparison: z.object({ derivedAt: z.number() }) })
    .parse(await act({ action: 'derive-loop-comparison', runId }))
  expect(derivedAgain.comparison.derivedAt).toBe(derived.comparison.derivedAt)
  expect(reasonsOf(await act({ action: 'score-loop-paired-run', runId }))).toContain(
    'loop_run_closed'
  )
  // Even the closed comparison is data: when sharing is revoked only after
  // the outer scope check admits (catalog calls 1-2 approved, call 3 revoked
  // at the derive recheck), deriving again returns fresh refusals with no
  // comparison data, and the stored result is unmutated afterwards.
  let catalogCalls = 0
  const revokedMidDerive = await act(
    { action: 'derive-loop-comparison', runId },
    contextAs(() => {
      catalogCalls += 1
      return catalogCalls <= 2 ? [PROJECT] : []
    })
  )
  expect(revokedMidDerive).toMatchObject({ ok: false })
  expect(revokedMidDerive).not.toHaveProperty('comparison')
  expect(reasonsOf(revokedMidDerive)).toContain('loop_history_incomplete')
  const derivedAfterRevoke = z
    .object({ ok: z.literal(true), comparison: z.object({ derivedAt: z.number() }) })
    .parse(await act({ action: 'derive-loop-comparison', runId }))
  expect(derivedAfterRevoke.comparison.derivedAt).toBe(derived.comparison.derivedAt)
  // A validation case that disappears after freezing refuses the pin by name
  // instead of silently shrinking the planned denominator to the survivors.
  // The exact original row is restored afterwards (same caseKey, revision and
  // digest), so the frozen records the candidate pins stay intact for the
  // supersession segment below; reseeding would mint new case identities.
  {
    const db3 = new EvaluationsDb(profile)
    let originalRow: Record<string, string | number | null>
    try {
      originalRow = z
        .record(z.string(), z.union([z.string(), z.number(), z.null()]))
        .parse(db3.db.prepare('SELECT * FROM dataset_cases WHERE case_key = ?').get(control))
      db3.db.prepare('DELETE FROM dataset_cases WHERE case_key = ?').run(control)
    } finally {
      db3.close()
    }
    expect(
      reasonsOf(
        await act({
          action: 'prepare-loop-candidate',
          conditions: CONDITIONS,
          policyDigest: recommendation.policyDigest,
          baselinePolicyDigest: baseline.policyDigest,
          minimumUnits: 1,
          limits: LIMITS,
          reviewerDecisionId: 'owner-review-shrink',
          approvalExpiresAt: Date.now() + DAY
        })
      )
    ).toContain('loop_candidate_no_constraints')
    const db4 = new EvaluationsDb(profile)
    try {
      const columns = Object.keys(originalRow)
      db4.db
        .prepare(
          `INSERT INTO dataset_cases (${columns.join(', ')}) VALUES (${columns
            .map((column) => `@${column}`)
            .join(', ')})`
        )
        .run(originalRow)
    } finally {
      db4.close()
    }
  }
  // A derived run is closed: no new folders open under it, refused by reasons.
  const closedOpen = await act({ action: 'open-loop-attempt', runId })
  expect(closedOpen).toMatchObject({ ok: false })
  expect(reasonsOf(closedOpen)).toContain('loop_run_closed')
  // A caller who already lacks access is refused at the outer scope check,
  // before any handler code runs: the invoke itself throws scope_denied.
  await expect(
    act(
      { action: 'start-loop-paired-run', candidateDigest: prepared.candidateDigest },
      contextAs([])
    )
  ).rejects.toThrow('scope_denied')
  // An expired owner approval refuses by name.
  vi.setSystemTime(expiresAt + 1000)
  await act({ action: 'read-now' })
  expect(
    reasonsOf(
      await act({ action: 'start-loop-paired-run', candidateDigest: prepared.candidateDigest })
    )
  ).toContain('loop_candidate_approval_expired')
  vi.setSystemTime(expiresAt - 1000)
  await act({ action: 'read-now' })
  // A superseded freeze fails the start inside its transaction: the refusal
  // comes back and no dataset experiment is orphaned without its run. This
  // runs before withdrawal below, while the candidate is still intact, so the
  // start actually reaches registration.
  const countExperiments = () => {
    const db2 = new EvaluationsDb(profile)
    try {
      return z
        .object({ n: z.number() })
        .parse(
          db2.db
            .prepare('SELECT COUNT(*) AS n FROM dataset_experiments WHERE project_key = ?')
            .get(PROJECT)
        ).n
    } finally {
      db2.close()
    }
  }
  // Supersession is triggered by freezing the same intact dataset again:
  // the new freeze gets a different id while the candidate pin still points
  // at the original freeze with its original case identities.
  const refrozen = await (async () => {
    const db5 = new EvaluationsDb(profile)
    try {
      const vault5 = await EvaluatorVault.create(workingSecrets, false)
      const cases5 = new CaseStore(db5, vault5, PROJECT)
      return new FamilyPartitions(cases5, vault5).freeze(
        { fixone: 'validation', holdone: 'holdout' },
        'owner'
      )
    } finally {
      db5.close()
    }
  })()
  expect(refrozen.freezeId).not.toBe(prepared.candidate.dataset.freezeId)
  const beforeFailedStart = countExperiments()
  expect(
    await act({ action: 'start-loop-paired-run', candidateDigest: prepared.candidateDigest })
  ).toMatchObject({ problem: 'freeze_superseded' })
  expect(countExperiments()).toBe(beforeFailedStart)
  // Withdrawal ends the candidate for every later execution path.
  expect(
    await act({
      action: 'withdraw-policy',
      policyDigest: recommendation.policyDigest,
      conditions: CONDITIONS
    })
  ).toEqual({ ok: true })
  expect(
    reasonsOf(
      await act({ action: 'start-loop-paired-run', candidateDigest: prepared.candidateDigest })
    )
  ).toContain('loop_policy_withdrawn')
  // Cleanup stays reachable after withdrawal, with no candidate guard and no
  // paths returned: the abandoned folder closes again idempotently, and the
  // whole run abandons whatever folders remain.
  expect(
    await act({ action: 'abandon-loop-attempt', runId, workspaceId: abandoned.workspaceId })
  ).toEqual({ ok: true })
  expect(await act({ action: 'abandon-loop-paired-run', runId })).toMatchObject({ ok: true })

  // Deleting the stored runs also closes the folders of a run that is still open.
  // No page lists them afterwards, and one would hold back every hidden test.
  const withStore = async <T>(
    work: (store: RecordedStore, loops: StoredLoops) => T | Promise<T>
  ) => {
    const db6 = new EvaluationsDb(profile)
    try {
      const { store } = await recordedStoreFor(desktop(), db6, PROJECT)
      return await work(store, new StoredLoops(db6, PROJECT))
    } finally {
      db6.close()
    }
  }
  const [folder] = await withStore(async (store, loops) => {
    const [stored] = loops.pairedRuns()
    if (!stored) {
      throw new Error('expected the stored run')
    }
    const stillOpen = { ...stored, runId: 'looprun-still-open' }
    loops.savePairedRun(stillOpen, Date.now())
    const findWork = loopFindWork(stillOpen, () => false)
    await openAttemptFolders(store, stillOpen.runId, Date.now(), findWork)
    return openFolders(store)
  })
  expect(existsSync(folder?.path ?? '')).toBe(true)
  // A key store that is only locked may open again, so the run that names the folder stays.
  const locked = { ...workingSecrets, get: () => Promise.reject(new Error('locked')) }
  await expect(
    invoke(
      'panel.action',
      { ...desktop(), secrets: locked },
      { projectKey: PROJECT, action: 'delete' }
    )
  ).rejects.toThrow('vault_unavailable')
  expect(await withStore((_store, loops) => loops.pairedRuns())).not.toEqual([])
  await invoke('panel.action', desktop(), { projectKey: PROJECT, action: 'delete' })
  expect(await withStore((store, loops) => [openFolders(store), loops.pairedRuns()])).toEqual([
    [],
    []
  ])
  expect(existsSync(folder?.path ?? '')).toBe(false)
})
