import { describe, expect, it } from 'vitest'
import { planChecks } from './pr-check-plan.mjs'
import {
  aggregateJob,
  aggregateNeeds,
  aggregateSelectors,
  aggregateShell,
  aggregateShouldRun,
  aggregateWorkflow,
  compileAggregateExpression
} from './pr-aggregate-gate-context.mjs'

const results = ['success', 'failure', 'cancelled', 'skipped', '', 'unknown', undefined, null]
const admitted = (needs, cancelled = false) =>
  aggregateShouldRun(
    { needs, github: { event: { pull_request: { draft: false } } } },
    cancelled
  ).coerceString() === 'true'

describe('explicit PR aggregate result', () => {
  it('keeps every required dependency and the existing failure reporter', () => {
    expect(aggregateJob.name).toBe('PR checks passed')
    expect([...aggregateJob.needs].sort()).toEqual(
      Object.keys(aggregateWorkflow.jobs)
        .filter((job) => !['verify', 'unit_selection_evidence'].includes(job))
        .sort()
    )
    for (const job of ['e2e', 'terminal_ime_native', 'unit_selection_evidence']) {
      expect(aggregateJob.needs).not.toContain(job)
    }
    expect(aggregateJob['continue-on-error']).toBeUndefined()
    expect(aggregateShell['continue-on-error']).toBeUndefined()
    expect(aggregateShell.env.NEEDS).toBe('${{ toJSON(needs) }}')
  })

  it.each([
    ['config/storybook/vitest.config.ts', false, '0'],
    ['tests/e2e/helpers/storybook-live-entries.ts', false, '0'],
    ['tests/e2e/storybook-parity.spec.ts', false, '0'],
    ['config/storybook/preview.ts', true, '1'],
    ['src/main/ipc/pty.ts', false, '1']
  ])(
    'assigns Storybook typechecking for %s without unrelated browser work',
    (file, alignment, skip) => {
      const files = [file]
      const { checks } = planChecks(
        {
          files,
          edited: files,
          lines: new Map(),
          base: 'HEAD',
          source: 'HEAD',
          links: [],
          imports: () => new Set(),
          visualChange: false
        },
        { PR_NUMBER: '41' }
      )
      const { code_paths, preflight, 'storybook-alignment': alignmentJob } = aggregateWorkflow.jobs
      const filter = {
        outputs: Object.fromEntries(
          Object.entries(checks).map(([key, value]) => [key, String(value)])
        )
      }
      const needs = aggregateNeeds(
        'false',
        Object.fromEntries(
          ['typecheck', 'storybook-alignment', 'storybook_typecheck'].map((name) => [
            name,
            compileAggregateExpression(code_paths.outputs[name], ['steps'])({
              steps: { filter }
            }).coerceString()
          ])
        )
      )
      expect(needs['storybook-alignment'].result).toBe(alignment ? 'success' : 'skipped')
      expect(alignmentJob.uses).toBe('./.github/workflows/storybook-review.yml')
      const step = preflight.steps.find(({ id }) => id === 'typecheck')
      expect(compileAggregateExpression(step.env.SELECTED)({ needs }).coerceString()).toBe('true')
      expect(
        compileAggregateExpression(step.env.QUIRKY_SKIP_STORYBOOK_TYPECHECK)({
          needs
        }).coerceString()
      ).toBe(skip)
    }
  )

  it('gates only on jobs that report through the classifier', () => {
    const forkJobs = Object.keys(aggregateWorkflow.jobs).filter((job) => /fork/i.test(job))
    expect(forkJobs).toEqual([])
    expect(aggregateJob.needs.filter((job) => /fork/i.test(job))).toEqual([])
    expect(Object.keys(aggregateShell.env).filter((name) => name.startsWith('FORK'))).toEqual([])
  })

  it('runs for code, docs and mixed plans after every dependency outcome', () => {
    for (const selected of ['true', 'false']) {
      const plan = aggregateNeeds(selected)
      expect(admitted(plan)).toBe(true)
      for (const job of aggregateJob.needs) {
        for (const result of results) {
          const needs = aggregateNeeds(selected)
          needs[job].result = result
          expect(admitted(needs), `${selected}/${job}/${result}`).toBe(true)
          expect(admitted(needs, true), `${selected}/${job}/${result}`).toBe(false)
        }
        const missing = aggregateNeeds(selected)
        delete missing[job]
        expect(admitted(missing), `${selected}/${job}/missing`).toBe(true)
        expect(admitted(missing, true), `${selected}/${job}/missing`).toBe(false)
      }
    }
    expect(admitted(aggregateNeeds('false', { test: 'true', typecheck: 'true' }))).toBe(true)
    expect(admitted({})).toBe(true)
    expect(admitted({}, true)).toBe(false)
  })

  it('passes raw selectors before case-insensitive Actions comparisons', () => {
    const outputs = aggregateWorkflow.jobs.code_paths.outputs
    for (const output of aggregateSelectors) {
      expect(outputs[output]).toContain(`steps.filter.outputs.${output}`)
    }
    const compare = compileAggregateExpression("needs.value == 'true'")
    expect(compare({ needs: { value: 'TRUE' } }).coerceString()).toBe('true')
  })
})
