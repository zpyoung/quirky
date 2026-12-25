import { expect, it } from 'vitest'
import { NO_TRIAL_SPEND } from './deployment-budget'
import {
  CANDIDATE,
  configuration,
  COHORT,
  deployment,
  PRIOR,
  run,
  selection,
  sha,
  START,
  WINDOW
} from './deployment-fixtures'
import { assignRun, type Assignment } from './run-assignment'

type Input = Parameters<typeof assignRun>[0]
const input = (change: Partial<Input> = {}): Input => ({
  deployment,
  trialStartedAt: START,
  selection: { ...selection, trialDeploymentId: deployment.id },
  run: run('task-1'),
  existing: null,
  earlierForTask: [],
  otherTrials: [],
  candidateRuns: 0,
  reviewedRuns: 0,
  spend: NO_TRIAL_SPEND,
  now: START,
  ...change
})
const assign = (change: Partial<Input> = {}): Assignment => assignRun(input(change)).assignment
const tasks = Array.from({ length: 400 }, (_, index) => run(`task-${index}`))
const taskIn = (arm: Assignment['arm']) => {
  const found = tasks.find((entry) => assign({ run: entry }).arm === arm)
  if (!found) {
    throw new Error('no_task_in_arm')
  }
  return found
}

it('splits tasks by the declared share and pins each arm to its configuration', () => {
  const exposure = { ...deployment.exposure, permille: 200 }
  const assigned = tasks.map((entry) =>
    assign({ run: entry, deployment: { ...deployment, exposure } })
  )
  const candidates = assigned.filter(({ arm }) => arm === 'candidate')
  expect(candidates.length).toBeGreaterThan(50)
  expect(candidates.length).toBeLessThan(110)
  expect(candidates.every((entry) => entry.configuration === CANDIDATE)).toBe(true)
  expect(
    assigned.every(({ arm, configuration: pinned }) => arm === 'candidate' || pinned === PRIOR)
  ).toBe(true)
})

it('repeats a lost write after a restart, and keeps a stored one after the salt changes', () => {
  const first = tasks.map((entry) => assign({ run: entry }))
  expect(tasks.map((entry) => assign({ run: entry }))).toEqual(first)
  const resalted = { ...deployment, salt: 'salt-2' }
  const redrawn = tasks.map((entry) => assign({ run: entry, deployment: resalted }))
  expect(redrawn.map(({ arm }) => arm)).not.toEqual(first.map(({ arm }) => arm))
  for (const [index, existing] of first.entries()) {
    const again = assignRun(input({ run: tasks[index], deployment: resalted, existing }))
    expect(again).toEqual({ assignment: existing, isNew: false })
  }
})

it('keeps a retry in the arm of its task even past the cap and the window', () => {
  const task = taskIn('candidate')
  const retry = { ...task, runId: 'retry' }
  const late = { candidateRuns: 100, now: START + WINDOW }
  const earlierForTask = [assign({ run: task })]
  expect(assign({ run: retry, earlierForTask, ...late })).toMatchObject({
    arm: 'candidate',
    configuration: CANDIDATE,
    runId: 'retry'
  })
  expect(assign({ run: retry, ...late }).arm).toBe('excluded')
})

it('keeps a retry in the arm of its task while other records can not be read', () => {
  const task = taskIn('candidate')
  const earlierForTask = [assign({ run: task })]
  const retry = { ...task, runId: 'retry' }
  for (const change of [{ otherTrials: null }, { run: { ...retry, providers: null } }]) {
    expect(assign({ run: retry, earlierForTask, ...change })).toMatchObject({
      arm: 'candidate',
      configuration: CANDIDATE
    })
  }
})

it('closes both arms at the cap, so the baseline stays randomized', () => {
  const arms = tasks.map((entry) => assign({ run: entry, candidateRuns: 100, reviewedRuns: 100 }))
  expect(new Set(arms.map(({ arm }) => arm))).toEqual(new Set(['excluded']))
  expect(arms[0]?.reasons[0]?.code).toBe('exposure_cap_reached')
})

it('leaves out every run that could contaminate a cohort, with the reason', () => {
  const choice = configuration('e', 'f')
  const elsewhere = { ...assign({ run: taskIn('baseline') }), deploymentId: 'deployment-0' }
  const cases: [Partial<Input>, string, Assignment['configuration']][] = [
    [{ run: run('t', { userChoice: choice }) }, 'user_choice', choice],
    [{ run: run('t', { isStarted: true }) }, 'run_already_started', null],
    [{ run: run('t', { cohort: { ...COHORT, risk: null } }) }, 'cohort_unknown', null],
    [{ run: run('t', { cohort: { ...COHORT, risk: 'low' } }) }, 'cohort_mismatch', null],
    [{ selection }, 'trial_not_active', null],
    [{ run: run('t', { providers: sha('9') }) }, 'provider_drift', PRIOR],
    [{ run: run('t', { providers: null }) }, 'provider_unknown', PRIOR],
    [{ otherTrials: [elsewhere] }, 'task_in_other_trial', PRIOR],
    [{ otherTrials: null }, 'earlier_assignments_unknown', PRIOR],
    [{ spend: null }, 'usage_unknown', PRIOR]
  ]
  for (const [change, code, pinned] of cases) {
    expect(assign(change)).toMatchObject({
      arm: 'excluded',
      configuration: pinned,
      reasons: [{ code }]
    })
  }
})
