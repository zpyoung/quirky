import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import {
  aggregateNeeds,
  aggregateRequiredJobs,
  aggregateSelectors,
  aggregateShell,
  aggregateSource
} from './pr-aggregate-gate-context.mjs'
import { verifyWorkflowResults } from './pr-workflow-results.mjs'

function verify(needs) {
  return runInNewContext(aggregateShell.run, {
    process: {
      env: { NEEDS: JSON.stringify(needs), GITHUB_SHA: aggregateSource, PR_HEAD: 'c'.repeat(40) }
    }
  })
}

it('accepts complete docs, code and targeted plans for the tested merge revision', () => {
  for (const needs of [
    aggregateNeeds('true'),
    aggregateNeeds('false'),
    aggregateNeeds('false', { test: 'true', workflow_contracts: 'true' }),
    aggregateNeeds('false', { rust_native: 'true', lock: 'true', typecheck: 'true' })
  ]) {
    expect(verify(needs)).toBe(aggregateSource)
  }
})

it.each(['startup', 'modules'])(
  'requires packaged evidence when only %s is selected',
  (selector) => {
    const needs = aggregateNeeds('false', { [selector]: 'true' })
    expect(verify(needs)).toBe(aggregateSource)
    needs.startup.result = 'skipped'
    expect(() => verify(needs)).toThrow()
  }
)

it('rejects missing, failed, cancelled, unexpected and incorrectly skipped results', () => {
  for (const selected of ['true', 'false']) {
    for (const job of ['code_paths', ...aggregateRequiredJobs]) {
      for (const result of [
        'success',
        'skipped',
        'failure',
        'cancelled',
        'timed_out',
        '',
        'unknown',
        undefined,
        null
      ]) {
        const needs = aggregateNeeds(selected)
        if (needs[job].result === result) {
          continue
        }
        needs[job].result = result
        expect(() => verify(needs), `${job}/${result}`).toThrow()
      }
      const needs = aggregateNeeds(selected)
      delete needs[job]
      expect(() => verify(needs)).toThrow()
    }
  }
})

it('rejects malformed or masked selectors even if an OR branch succeeds', () => {
  for (const selector of aggregateSelectors) {
    for (const value of ['', 'TRUE', 'False', '0', '1', 'unknown', 'true\n', null, undefined]) {
      for (const selected of ['true', 'false']) {
        expect(() => verify(aggregateNeeds(selected, { [selector]: value })), selector).toThrow()
      }
    }
  }
})

it('cannot bypass workflow runs, lose their plan, or reuse a different revision', () => {
  const skipped = aggregateNeeds('false', { workflow_contracts: 'true' })
  expect(() => verify(skipped)).toThrow()
  for (const [job, key, value] of [
    ['code_paths', 'source', 'e'.repeat(40)],
    ['code_paths', 'head', 'a'.repeat(40)],
    ['code_paths', 'base', ''],
    ['code_paths', 'plan_id', ''],
    ['unit_plan', 'plan_source_sha', 'c'.repeat(40)],
    ['unit_plan', 'plan_base_sha', 'a'.repeat(40)],
    ['unit_plan', 'workflow_contracts', 'false'],
    ['unit_plan', 'plan_artifact_id', ''],
    ['unit_plan', 'plan_sha256', ''],
    ['test', 'verified_contract_plan', ''],
    ['test', 'verified_contract_plan', 'e'.repeat(64)]
  ]) {
    const needs = aggregateNeeds('true')
    needs[job].outputs[key] = value
    expect(() => verify(needs), `${job}/${key}`).toThrow()
  }
})

it('requires each contracted file to be assigned once and actually pass on its shard', () => {
  const file = 'config/scripts/ci-draft-pr-admission.test.mjs'
  const plan = { workflowContracts: [file] }
  const assignment = { selectedShard: 1, shards: [{ files: [file] }, { files: [] }] }
  const timing = { shard: { index: 1, count: 2 }, results: { [file]: 'passed' } }
  const expected = { index: 1, count: 2 }
  expect(verifyWorkflowResults(plan, assignment, timing, expected)).toEqual([file])
  expect(() => verifyWorkflowResults(plan, assignment, timing, { index: 2, count: 2 })).toThrow()
  expect(() =>
    verifyWorkflowResults(plan, assignment, timing, { ...expected, source: aggregateSource })
  ).toThrow()
  for (const state of ['skipped', 'failed', undefined]) {
    expect(() =>
      verifyWorkflowResults(plan, assignment, { ...timing, results: { [file]: state } }, expected)
    ).toThrow()
  }
  for (const files of [[], [file, file]]) {
    expect(() =>
      verifyWorkflowResults(
        plan,
        { selectedShard: 1, shards: [{ files }, { files: [] }] },
        timing,
        expected
      )
    ).toThrow()
  }
  expect(() => verifyWorkflowResults(plan, assignment, undefined, expected)).toThrow()
})
