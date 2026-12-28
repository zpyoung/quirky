import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parse } from 'yaml'
import {
  aggregateWorkflow as pr,
  compileAggregateExpression
} from './pr-aggregate-gate-context.mjs'
import { UNIT_SHARDS_PLANNED_MARKER } from './ci-linux-runner-share.mjs'
import { classifyPrJobs, requestedPrUnitMode } from './pr-code-change-scope.mjs'

const workflow = (name) => parse(readFileSync(`.github/workflows/${name}.yml`, 'utf8'))
const nightly = workflow('unit-plan')
const units = workflow('unit-tests')
const darwinUnits = workflow('unit-darwin')
const wire = workflow('unit-wire-compat')
const evidence = workflow('unit-selection-evidence')
const contexts = ['github', 'needs', 'inputs', 'steps', 'vars', 'job', 'runner', 'matrix']
const sha = 'a'.repeat(40)
const base = 'b'.repeat(40)
const digest = 'c'.repeat(64)

function value(expression, context, cancelled = false) {
  if (expression === undefined || typeof expression === 'boolean') {
    return expression === false ? 'false' : 'true'
  }
  return compileAggregateExpression(expression, contexts)(context, cancelled).coerceString()
}

function inputsFor(caller, context) {
  return {
    ...Object.fromEntries(
      Object.entries(units.on.workflow_call.inputs).map(([name, input]) => [name, input.default])
    ),
    ...Object.fromEntries(
      Object.entries(caller.with).map(([name, input]) => {
        if (typeof input !== 'string' || !input.startsWith('${{')) {
          return [name, input]
        }
        const evaluated = value(input, context)
        return [
          name,
          units.on.workflow_call.inputs[name].type === 'boolean' ? evaluated === 'true' : evaluated
        ]
      })
    )
  }
}

it('defaults eligible ready PRs to affected tests while retaining stable full shadow samples', () => {
  expect(requestedPrUnitMode(undefined, 41)).toBe('selected')
  expect(requestedPrUnitMode(undefined, 40)).toBe('shadow')
  expect(requestedPrUnitMode('selected', 40)).toBe('shadow')
  expect(requestedPrUnitMode('shadow', 41)).toBe('shadow')
  expect(requestedPrUnitMode('full', 41)).toBe('full')
  expect(requestedPrUnitMode('typo', 41)).toBe('full')
  expect(requestedPrUnitMode(undefined, '')).toBe('shadow')

  const { code_paths, preflight, test } = pr.jobs
  const context = {
    github: {
      event_name: 'pull_request',
      event: { action: 'ready_for_review', pull_request: { draft: false, number: 41 } }
    },
    vars: {},
    job: { status: 'success' },
    needs: {
      code_paths: {
        result: 'success',
        outputs: { test: 'true', mobile_ci_tools: 'false', unit_selection_mode: 'selected' }
      },
      preflight: { result: 'success', outputs: {} }
    }
  }
  const scope = code_paths.steps.find((step) => step.id === 'filter')
  const plan = preflight.steps.find((step) => step.id === 'unit-plan')
  expect(value(scope.env.PR_NUMBER, context)).toBe('41')
  expect(value(code_paths.if, context)).toBe('true')
  expect(value(plan.env.QUIRKY_PULL_REQUEST_DRAFT, context)).toBe('false')
  expect(value(plan.env.QUIRKY_UNIT_SELECTION_MODE, context)).toBe('selected')
  expect(value(plan.env.PREFLIGHT_PHASE_SELECTED, context)).toBe('true')
  expect(plan.env.QUIRKY_UNIT_SELECTION_BASE_SHA).toBeUndefined()
  expect(value(test.if, context)).toBe('true')

  context.needs.code_paths.outputs.mobile_ci_tools = 'true'
  expect(value(plan.env.PREFLIGHT_PHASE_SELECTED, context)).toBe('false')
  expect(value(test.if, context)).toBe('false')
  context.github.event.pull_request.draft = true
  expect(value(code_paths.if, context)).toBe('false')
})

it('marks preflight only when routing will fan out unit shards, keeping required names', () => {
  const { preflight, verify } = pr.jobs
  expect(verify.name).toBe('PR checks passed')
  expect(preflight.name.startsWith('static analysis and typecheck')).toBe(true)
  const expression = preflight.name.match(/\$\{\{.*\}\}/s)[0]
  const contextFor = (outputs) => ({ needs: { code_paths: { result: 'success', outputs } } })
  expect(value(expression, contextFor({ test: 'true', mobile_ci_tools: 'false' }))).toContain(
    UNIT_SHARDS_PLANNED_MARKER
  )
  expect(value(expression, contextFor({ test: 'true', mobile_ci_tools: 'true' }))).toBe('')
  expect(value(expression, contextFor({ test: 'false', mobile_ci_tools: 'false' }))).toBe('')
})

it.each([
  { change: 'Darwin inputs', run_macos: 'true', selected: 'true' },
  { change: 'a proven Darwin exclusion', run_macos: 'false', selected: 'false' },
  { change: 'a classification with no verdict', selected: 'true' },
  { change: 'Mobile CI tools only', mobile_ci_tools: 'true', selected: 'false' },
  {
    change: 'docs only',
    test: String(classifyPrJobs(['README.md'], { allowMobileCiTools: true }).test),
    selected: 'false'
  }
])(
  'routes $change to the Darwin job from code_paths',
  ({ test = 'true', mobile_ci_tools = 'false', run_macos, selected }) => {
    const { code_paths, darwin } = pr.jobs
    const scope = code_paths.steps.find((step) => step.id === 'darwin-scope')
    const context = {
      steps: {
        filter: { outputs: { test, mobile_ci_tools } },
        'darwin-scope': { outputs: run_macos ? { run_macos } : {} }
      }
    }
    expect(value(scope.if, context)).toBe(String(test === 'true' && mobile_ci_tools === 'false'))
    const output = value(code_paths.outputs.darwin, context)
    expect(output).toBe(selected)
    expect(value(darwin.if, { needs: { code_paths: { outputs: { darwin: output } } } })).toBe(
      selected
    )
    expect(darwin.needs).toEqual(['code_paths'])
  }
)

it.each([
  ['true', 'false'],
  ['false', 'true'],
  ['true', 'true'],
  ['false', 'false']
])('shares the Mac checkout for units=%s and Rust=%s', (darwin, rust_native) => {
  const context = { needs: { code_paths: { outputs: { darwin, rust_native } } } }
  const job = pr.jobs.darwin
  expect(value(job.if, context)).toBe(String(darwin === 'true' || rust_native === 'true'))
  expect(value(job.with.units, context)).toBe(darwin)
  expect(value(job.with.rust, context)).toBe(rust_native)
})

it('runs Darwin-only suites once per nightly and never inside the unit matrix', () => {
  const callers = Object.entries(nightly.jobs).filter(
    ([, job]) => job.uses === './.github/workflows/unit-darwin.yml'
  )
  expect(callers.map(([name]) => name)).toEqual(['darwin'])
  expect(nightly.jobs.darwin.needs).toBeUndefined()
  expect(nightly.jobs.refresh.needs).toContain('darwin')
  expect(
    Object.values(units.jobs).filter((job) => String(job['runs-on']).startsWith('macos'))
  ).toEqual([])
})

it('runs ordinary PR shards on ARM while integration lanes and the nightly run stay on x64', () => {
  const runner = (caller, lane) => {
    const inputs = inputsFor(caller, { needs: {}, inputs: {}, github: {} })
    return value(units.jobs.test['runs-on'], { inputs, matrix: { shard: { lane } } })
  }
  expect(runner(pr.jobs.test)).toBe('ubuntu-24.04-arm')
  expect(runner(pr.jobs.test, 'integration')).toBe('ubuntu-latest')
  expect(units.jobs.relay_integration['runs-on']).toBe('ubuntu-latest')
  expect(runner(nightly.jobs.full)).toBe('ubuntu-latest')
})

it('gives re-run shards the same plan artifact and provenance as their successful planner', () => {
  const planOutputs = {
    shards: '[{"index":1,"count":1}]',
    plan_artifact_id: '4271',
    plan_mode: 'selected',
    plan_source_sha: sha,
    plan_base_sha: base,
    plan_sha256: digest
  }
  const inputs = inputsFor(pr.jobs.test, {
    needs: {
      preflight: { outputs: planOutputs },
      code_paths: { outputs: { quirkyd_browser: 'false' } }
    }
  })
  const { steps } = units.jobs.test
  const download = steps.find((step) => step.uses?.startsWith('actions/download-artifact@'))
  const run = steps.find((step) => step.name === 'Test shard')
  for (const run_attempt of [1, 2]) {
    const context = { inputs, github: { run_attempt } }
    expect(value(download.if, context)).toBe('true')
    expect(value(download.with['artifact-ids'], context)).toBe('4271')
    expect(download.with.name).toBeUndefined()
    expect(download['continue-on-error']).not.toBe(true)
    expect(value(run.env.QUIRKY_UNIT_EXPECTED_MODE, context)).toBe('selected')
    expect(value(run.env.UNIT_PLAN_SOURCE_SHA, context)).toBe(sha)
    expect(value(run.env.QUIRKY_UNIT_SELECTION_BASE_SHA, context)).toBe(base)
    expect(value(run.env.QUIRKY_UNIT_SELECTION_PLAN_SHA256, context)).toBe(digest)
  }
  expect(value(units.jobs.relay_integration.if, { inputs })).toBe('false')
})

it.each(['schedule', 'workflow_dispatch'])(
  'runs the full unfiltered matrix with Darwin, relay and release crossing on %s',
  (event_name) => {
    const outputs = {
      full_sha256: digest,
      full_artifact_id: '711',
      full_shards: '[{"index":1,"count":1}]',
      source_sha: sha
    }
    const context = {
      github: { event_name },
      inputs: { reference_base: '' },
      needs: { plan: { outputs } }
    }
    const { full, plan, selected, comparison, 'cross-version-wire': compat } = nightly.jobs
    const inputs = inputsFor(full, context)
    expect(inputs).toMatchObject({
      plan_mode: 'full',
      plan_sha256: digest,
      plan_artifact_id: '711',
      plan_source_sha: sha,
      shards: outputs.full_shards
    })
    expect(value(full.if, context)).toBe('true')
    expect(value(plan.if, context)).toBe('true')
    expect(value(selected.if, context)).toBe('false')
    expect(value(plan.steps.find((step) => step.id === 'plan').if, context)).toBe('false')
    expect(value(comparison.if, context)).toBe('false')
    expect(value(nightly.jobs.darwin.if, context)).toBe('true')
    expect(value(darwinUnits.jobs['macos-only'].if, context)).toBe('true')
    expect(value(units.jobs.relay_integration.if, { inputs })).toBe('true')
    expect(pr.jobs['cross-version-wire'].uses).toBe(compat.uses)
    expect(nightly.permissions).toEqual({ contents: 'read' })

    const wireContext = { ...context, steps: { release: { outputs: { exists: 'true' } } } }
    const steps = wire.jobs.wire.steps
    expect(
      value(
        steps.find((step) => step.run?.includes('check:daemon-protocol-crossing')).if,
        wireContext
      )
    ).toBe('true')
    expect(value(steps.find((step) => step.run?.includes('vitest run')).if, wireContext)).toBe(
      'true'
    )
    expect(
      value(
        steps.find((step) => step.run?.includes('check:runtime-launcher-protocol-ratchet')).if,
        wireContext
      )
    ).toBe('false')
  }
)

it('admits selected-versus-full comparison only on explicit reference dispatch and does not ignore failure', () => {
  const { plan, comparison, selected } = nightly.jobs
  const planStep = plan.steps.find((step) => step.id === 'plan')
  const context = {
    github: { event_name: 'workflow_dispatch' },
    inputs: { reference_base: base },
    needs: { full: { result: 'failure' }, selected: { result: 'success' } }
  }
  expect(value(planStep.if, context)).toBe('true')
  expect(value(selected.if, context)).toBe('true')
  expect(planStep.env.QUIRKY_UNIT_SELECTION_MODE).toBe('selected')
  expect(planStep.env.QUIRKY_UNIT_SELECTION_CONTEXT).toBe('reference')
  expect(value(planStep.env.QUIRKY_UNIT_SELECTION_BASE_SHA, context)).toBe(base)
  expect(selected.needs).toBe('plan')
  expect(value(comparison.if, context)).toBe('true')
  expect(value(comparison.if, context, true)).toBe('false')
  expect(
    value(evidence.jobs.selection_evidence['continue-on-error'], { inputs: comparison.with })
  ).toBe('false')
  expect(
    value(evidence.jobs.selection_evidence['continue-on-error'], {
      inputs: { compare_reference: false }
    })
  ).toBe('true')
  context.github.event_name = 'schedule'
  expect(value(planStep.if, context)).toBe('false')
  expect(value(selected.if, context)).toBe('false')
  expect(value(comparison.if, context)).toBe('false')
})
