import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcessSync } from '@quirky/process-host'
import { expect, it, onTestFinished } from 'vitest'
import { parse } from 'yaml'
import { compileAggregateExpression } from './pr-aggregate-gate-context.mjs'

const readWorkflow = (file) => parse(readFileSync(`.github/workflows/${file}`, 'utf8'))
const workflows = readdirSync('.github/workflows')
  .filter((file) => /\.ya?ml$/.test(file))
  .flatMap((file) => {
    const workflow = readWorkflow(file)
    const events = workflow.on
    const hasPullRequest =
      typeof events === 'string'
        ? events === 'pull_request'
        : Array.isArray(events)
          ? events.includes('pull_request')
          : Object.hasOwn(events ?? {}, 'pull_request')
    return hasPullRequest && file !== 'ci-closed-pr-caches.yml' ? [{ file, workflow }] : []
  })

function admitted(
  condition,
  draft,
  needs = {},
  eventName = 'pull_request',
  inputs = {},
  event = {}
) {
  const failed = Object.values(needs).some((job) => job.result === 'failure')
  const source = String(condition ?? 'true').replace(/\bfailure\(\)/g, failed ? 'true' : 'false')
  return (
    compileAggregateExpression(source, ['github', 'needs', 'inputs'])({
      github: {
        event_name: eventName,
        repository: 'stablyai/orca',
        event: { ...event, pull_request: { draft } }
      },
      needs,
      inputs
    }).coerceString() === 'true'
  )
}

it.each(workflows)('$file starts no CI jobs for a draft PR', ({ workflow }) => {
  const needs = Object.fromEntries(
    Object.keys(workflow.jobs).map((id) => [id, { result: 'skipped', outputs: {} }])
  )
  for (const [id, job] of Object.entries(workflow.jobs)) {
    // Jobs without a status function inherit success(), so skipped parents block them.
    if (job.needs && !/\b(?:cancelled|always|success|failure)\(/.test(job.if ?? '')) {
      continue
    }
    expect(admitted(job.if, true, needs), id).toBe(false)
  }
})

const prWorkflow = readWorkflow('pr.yml')
const retargetWorkflow = readWorkflow('storybook-retarget.yml')

it('starts retarget detection only when a ready PR changes base without replacing required CI', () => {
  expect(prWorkflow.on.pull_request.types).not.toContain('edited')
  expect(retargetWorkflow.on.pull_request.types).toEqual(['edited', 'converted_to_draft'])
  const { code_paths, 'storybook-alignment': alignment } = retargetWorkflow.jobs
  const edited = (changes) => ({ action: 'edited', changes })
  const detects = (draft, changes) =>
    admitted(code_paths.if, draft, {}, 'pull_request', {}, edited(changes))

  const baseChange = { base: { ref: { from: 'old-base' } } }
  expect(detects(false, baseChange)).toBe(true)
  expect(detects(true, baseChange)).toBe(false)
  expect(detects(false, { title: { from: 'Old title' } })).toBe(false)
  expect(detects(false, { body: { from: 'Old body' } })).toBe(false)

  const group = retargetWorkflow.concurrency.group
  const groupKey = compileAggregateExpression(group.slice(group.indexOf('${{')), ['github'])
  const key = (action, changes) =>
    groupKey({
      github: { run_id: 72, event: { action, changes, pull_request: { number: 41 } } }
    }).coerceString()
  expect(key('edited', baseChange)).toBe('41')
  expect(key('converted_to_draft')).toBe('41')
  expect(key('edited', { title: { from: 'Old title' } })).toBe('metadata-72')
  expect(retargetWorkflow.concurrency['cancel-in-progress']).toBe(true)

  for (const storybook of ['true', 'false', '']) {
    expect(admitted(alignment.if, false, { code_paths: { outputs: { storybook } } })).toBe(
      storybook === 'true'
    )
  }
})

const lifecycleWorkflows = workflows.filter(({ file }) => file !== 'storybook-retarget.yml')
it.each(lifecycleWorkflows)(
  '$file starts CI when ready and cancels it when drafted',
  ({ workflow }) => {
    const types = workflow.on.pull_request.types
    expect(types).toEqual(
      expect.arrayContaining([
        'opened',
        'synchronize',
        'reopened',
        'ready_for_review',
        'converted_to_draft'
      ])
    )
    // A job with a status function starts even when a fork or rerun skips the jobs it needs.
    expect(
      Object.values(workflow.jobs).some(
        (job) => (!job.needs || /!cancelled\(\)/.test(job.if)) && admitted(job.if, false)
      )
    ).toBe(true)
    const concurrency = workflow.concurrency['cancel-in-progress']
    expect(typeof concurrency === 'boolean' ? concurrency : admitted(concurrency, true)).toBe(true)
  }
)

it.each(workflows)('$file keeps its non-PR entry points eligible', ({ workflow }) => {
  const needs = Object.fromEntries(
    Object.keys(workflow.jobs).map((id) => [id, { result: 'success', outputs: {} }])
  )
  for (const event of Object.keys(workflow.on).filter((name) => name !== 'pull_request')) {
    for (const [id, job] of Object.entries(workflow.jobs)) {
      expect(admitted(job.if, true, needs, event), `${event}/${id}`).toBe(
        admitted(job.if, false, needs, event)
      )
    }
  }
})

it('keeps the root and README guards on ready docs-only PRs without another runner', () => {
  const detector = prWorkflow.jobs.code_paths
  expect(admitted(detector.if, true)).toBe(false)
  expect(admitted(prWorkflow.jobs.verify.if, true)).toBe(false)
  expect(admitted(detector.if, false)).toBe(true)
  expect(detector.needs).toBeUndefined()
  for (const name of ['Reject new root-level files and folders', 'Check README local links']) {
    const step = detector.steps.find((candidate) => candidate.name === name)
    expect(step).toBeDefined()
    expect(step.if).toBeUndefined()
  }
  expect(prWorkflow.jobs.root_directory_guard).toBeUndefined()
})

it('keeps PR compiler checks out of the full benchmark and isolates a manual timing smoke', () => {
  const workflow = readWorkflow('ci-diagnostics.yml')
  const command = workflow.jobs.compilers.steps.find((step) =>
    step.run?.includes('benchmark-preflight-compilers.mjs')
  ).run
  const flags = (event_name, inputs) =>
    [...command.matchAll(/\$\{\{(.*?)\}\}/g)]
      .map(([, expression]) =>
        compileAggregateExpression(expression, ['github', 'inputs'])({
          github: { event_name },
          inputs
        }).coerceString()
      )
      .filter(Boolean)
  expect(flags('pull_request', {})).toEqual(['--parity-only'])
  expect(flags('workflow_dispatch', { suite: 'compiler-timing-smoke' })).toEqual(['--timing-smoke'])
  expect(flags('workflow_dispatch', { suite: 'preflight' })).toEqual([])
  const starts = (event, inputs) =>
    Object.entries(workflow.jobs)
      .filter(([, job]) => !job.needs && admitted(job.if, false, {}, event, inputs))
      .map(([name]) => name)
  expect(starts('pull_request', {})).toEqual(['compilers'])
  expect(starts('workflow_dispatch', { suite: 'compiler-timing-smoke' })).toEqual(['compilers'])
  expect(starts('workflow_dispatch', { suite: 'preflight' })).toEqual(['compilers', 'comparisons'])
  for (const suite of workflow.on.workflow_dispatch.inputs.suite.options) {
    if (suite !== 'preflight') {
      expect(starts('workflow_dispatch', { suite }), suite).toHaveLength(1)
    }
  }
})

const packagedStartup = readWorkflow('macos-packaged-startup.yml')
const packagedPR = readWorkflow('local-modules-package.yml')
const chatProof = readWorkflow('chat-workflow-proof.yml')

function portableJavascriptBuilds(job, workflow = packagedStartup) {
  const condition = compileAggregateExpression(workflow.jobs[job].if, ['github', 'needs', 'inputs'])
  return ({
    event = 'pull_request',
    draft = false,
    head = 'zpyoung/quirky',
    attempt = '1',
    branch = 'zpyoung/change',
    inputs = { packaged: true }
  } = {}) =>
    condition({
      github: {
        event_name: event,
        head_ref: event === 'pull_request' ? branch : '',
        repository: 'zpyoung/quirky',
        run_attempt: attempt,
        event:
          event === 'pull_request'
            ? {
                pull_request: {
                  draft,
                  head: { repo: { full_name: head, fork: head !== 'zpyoung/quirky' } }
                }
              }
            : {}
      },
      needs: {},
      inputs
    }).coerceString()
}

it.each(['stock-javascript', 'companion-javascript'])(
  'builds %s on Linux once for selected first-attempt own-repo PRs and matching manual runs',
  (job) => {
    const builds = portableJavascriptBuilds(job)
    const shared = portableJavascriptBuilds(job, packagedPR)
    const manual = (trial, module_experiment, attempt) =>
      builds({ event: 'workflow_dispatch', attempt, inputs: { trial, module_experiment } })

    for (const inputs of [{ startup: true }, { modules: true }, { startup: true, modules: true }]) {
      expect(builds({ inputs })).toBe('false')
      expect(shared({ inputs })).toBe('true')
      expect(shared({ inputs, draft: true })).toBe('false')
      expect(shared({ inputs, head: 'contributor/quirky' })).toBe('false')
      expect(shared({ inputs, attempt: '2' })).toBe('false')
    }
    expect(shared({ inputs: { startup: false, modules: false } })).toBe('false')
    expect(builds({ event: 'schedule', inputs: {} })).toBe('false')
    expect(manual('split', false)).toBe('true')
    expect(manual('split', true)).toBe('false')
    expect(manual('candidate-split', true)).toBe('true')
    expect(manual('candidate-split', false)).toBe('false')
    expect(manual('split', false, '2')).toBe('false')
    expect(manual('candidate-split', true, '2')).toBe('false')
    expect(manual('current', false)).toBe('false')
    expect(manual('control', true)).toBe('false')
    expect(manual('parallel', false)).toBe('false')
  }
)

it.each(['stock-javascript', 'companion-javascript'])(
  'builds the chat proof %s on Linux only when the Mac job will package it',
  (job) => {
    const builds = portableJavascriptBuilds(job, chatProof)
    expect(builds()).toBe('true')
    expect(builds({ draft: true })).toBe('false')
    expect(builds({ inputs: { packaged: false, removal: true } })).toBe('false')
    expect(builds({ attempt: '2' })).toBe('false')
    expect(builds({ event: 'workflow_dispatch', inputs: { frozen_run: '42' } })).toBe('false')
  }
)

function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function runDecisionStep(job, stepId, env) {
  const step = job.steps.find((candidate) => candidate.id === stepId)
  expect(step, stepId).toBeDefined()
  const dir = tempDir('ci-decision-')
  const output = join(dir, 'output')
  writeFileSync(output, '')
  const result = runProcessSync({
    program: 'bash',
    args: ['-c', step.run],
    env: {
      ...process.env,
      ...env,
      GITHUB_OUTPUT: output,
      ImageOS: 'macos15',
      ImageVersion: '15.0'
    }
  })
  const outputs = Object.fromEntries(
    readFileSync(output, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const separator = line.indexOf('=')
        return [line.slice(0, separator), line.slice(separator + 1)]
      })
  )
  return { code: result.code, stdout: result.stdout, outputs }
}

it.each([
  ['macos-packaged-startup.yml', packagedStartup, 'packaged-startup'],
  ['chat-workflow-proof.yml', chatProof, 'packaged']
])(
  '%s runs its Mac job only after both Linux producers succeed or are skipped',
  (_file, workflow, mac) => {
    const job = workflow.jobs[mac]
    expect(workflow.jobs['bundle-runners']).toBeUndefined()
    expect(workflow.jobs['stock-javascript'].needs).toBeUndefined()
    expect(workflow.jobs['companion-javascript'].needs).toBeUndefined()
    expect(job.needs).toEqual(['stock-javascript', 'companion-javascript'])
    const producers = (stock, companion) => ({
      'stock-javascript': { result: stock },
      'companion-javascript': { result: companion }
    })
    const runs = (draft, stock, companion) =>
      admitted(job.if, draft, producers(stock, companion), 'pull_request', { packaged: true })
    expect(runs(false, 'success', 'success')).toBe(true)
    expect(runs(false, 'skipped', 'skipped')).toBe(true)
    expect(runs(false, 'failure', 'success')).toBe(false)
    expect(runs(false, 'success', 'failure')).toBe(false)
    expect(runs(false, 'failure', 'failure')).toBe(false)
    expect(runs(true, 'success', 'success')).toBe(false)
    expect(runs(true, 'skipped', 'skipped')).toBe(false)
    for (const candidate of Object.values(workflow.jobs)) {
      for (const step of candidate.steps ?? []) {
        expect(step.run ?? '').not.toContain('await-run-artifact.sh')
        expect(step.run ?? '').not.toContain('await-job-runners.sh')
      }
    }
  }
)

it.each([
  ['macos-packaged-startup.yml', packagedStartup, 'packaged-startup'],
  ['chat-workflow-proof.yml', chatProof, 'packaged']
])(
  '%s downloads its Linux bundles with digest enforcement once they are usable',
  (_file, workflow, mac) => {
    const downloads = workflow.jobs[mac].steps.filter((step) =>
      String(step.uses ?? '').startsWith('actions/download-artifact@')
    )
    const bundles = downloads.filter((step) =>
      /^(chat-)?(stock|companion|named-main)-javascript-\$\{\{ github\.run_attempt \}\}$/.test(
        step.with?.name ?? ''
      )
    )
    const prefix = workflow === chatProof ? 'chat-' : ''
    expect(bundles.map((step) => step.with.name).sort()).toEqual([
      `${prefix}companion-javascript-\${{ github.run_attempt }}`,
      ...(workflow === packagedStartup ? ['named-main-javascript-${{ github.run_attempt }}'] : []),
      `${prefix}stock-javascript-\${{ github.run_attempt }}`
    ])
    for (const step of bundles) {
      expect(step.with['digest-mismatch']).toBe('error')
    }
  }
)

it('has no polling scripts or duplicate PR triggers for the packaged workflows', () => {
  expect(existsSync('.github/scripts/await-job-runners.sh')).toBe(false)
  expect(existsSync('.github/scripts/await-run-artifact.sh')).toBe(false)
  expect(existsSync('config/scripts/ci-await-job-runners.test.mjs')).toBe(false)
  for (const workflow of [packagedPR, packagedStartup, chatProof]) {
    expect(workflow.on).toHaveProperty('workflow_call')
    expect(workflow.on).not.toHaveProperty('pull_request')
  }
})

it('does not accept a successful reusable call without a successful Mac job', () => {
  const verify = packagedStartup.jobs.verify
  const results = (RESULT) => runDecisionStep(verify, 'result', { RESULT }).code
  expect(results('success')).toBe(0)
  for (const result of ['skipped', 'failure', 'cancelled', '']) {
    expect(results(result)).not.toBe(0)
  }
})

it('requires exact results for every selected packaged job and skips only unselected jobs', () => {
  const verify = packagedPR.jobs.verify
  const results = (env) => runDecisionStep(verify, 'results', env).code
  const shared = {
    STARTUP: 'true',
    MODULES: 'true',
    PORTABLE: 'true',
    RUN_ATTEMPT: '1',
    STARTUP_RESULT: 'success',
    MODULES_RESULT: 'success',
    STOCK_RESULT: 'success',
    COMPANION_RESULT: 'success'
  }
  expect(results(shared)).toBe(0)
  for (const [name, invalid] of [
    ['STARTUP_RESULT', 'skipped'],
    ['MODULES_RESULT', ''],
    ['STOCK_RESULT', 'cancelled'],
    ['COMPANION_RESULT', 'failure']
  ]) {
    expect(results({ ...shared, [name]: invalid }), name).not.toBe(0)
  }
  const local = {
    ...shared,
    PORTABLE: 'false',
    STOCK_RESULT: 'skipped',
    COMPANION_RESULT: 'skipped'
  }
  expect(results({ ...local, STOCK_RESULT: 'success' })).not.toBe(0)
  const retry = { ...shared, PORTABLE: 'false', RUN_ATTEMPT: '2' }
  expect(results(retry)).toBe(0)
  expect(results({ ...retry, STOCK_RESULT: 'skipped' })).toBe(0)
  expect(results({ ...retry, COMPANION_RESULT: 'failure' })).not.toBe(0)
  for (const lane of ['STARTUP', 'MODULES']) {
    const oneLane = { ...local, [lane]: 'false', [`${lane}_RESULT`]: 'skipped' }
    expect(results(oneLane)).toBe(0)
    expect(results({ ...oneLane, [`${lane}_RESULT`]: 'success' })).not.toBe(0)
  }
})

it('chooses frozen, Linux or local JavaScript from the chat producers\u2019 outputs', () => {
  const job = chatProof.jobs.packaged
  const sha = 'a'.repeat(40)
  const choose = (env) => runDecisionStep(job, 'build', env)
  const supported = {
    RUN_ATTEMPT: '1',
    STOCK_SUPPORTED: 'true',
    COMPANION_SUPPORTED: 'true',
    STOCK_SHA: sha,
    COMPANION_SHA: sha,
    EXPECTED_SHA: sha
  }

  expect(choose({ ...supported, FROZEN_RUN: '42' }).outputs.javascript).toBe('frozen')
  expect(choose({ ...supported, FROZEN_RUN: '' })).toMatchObject({
    code: 0,
    outputs: { javascript: 'linux' }
  })
  expect(choose({ ...supported, FROZEN_RUN: '', RUN_ATTEMPT: '2' }).outputs.javascript).toBe('mac')
  expect(
    choose({ ...supported, FROZEN_RUN: '', COMPANION_SUPPORTED: 'false' }).outputs.javascript
  ).toBe('mac')
  expect(
    choose({ ...supported, FROZEN_RUN: '', STOCK_SUPPORTED: 'false', COMPANION_SUPPORTED: 'false' })
      .outputs.javascript
  ).toBe('mac')
  expect(
    choose({
      FROZEN_RUN: '',
      STOCK_SUPPORTED: '',
      COMPANION_SUPPORTED: '',
      STOCK_SHA: '',
      COMPANION_SHA: '',
      EXPECTED_SHA: sha
    }).outputs.javascript
  ).toBe('mac')
  const mismatched = choose({ ...supported, FROZEN_RUN: '', COMPANION_SHA: 'b'.repeat(40) })
  expect(mismatched.code).not.toBe(0)
  expect(mismatched.stdout).toContain('::error::')
  expect(mismatched.outputs.javascript).toBeUndefined()
})

it('chooses the portable variant from the packaged producers\u2019 outputs', () => {
  const job = packagedStartup.jobs['packaged-startup']
  const sha = 'a'.repeat(40)
  const choose = (env) => runDecisionStep(job, 'portable', env)
  const supported = {
    RUN_ATTEMPT: '1',
    STOCK_SUPPORTED: 'true',
    COMPANION_SUPPORTED: 'true',
    STOCK_SHA: sha,
    COMPANION_SHA: sha,
    EXPECTED_SHA: sha
  }

  expect(choose({ ...supported, MODULES: 'false', NEEDS_STOCK: 'false' }).outputs).toMatchObject({
    variant: 'startup',
    stock: 'false'
  })
  expect(
    choose({ ...supported, MODULES: 'false', NEEDS_STOCK: 'false', RUN_ATTEMPT: '2' }).outputs
  ).toMatchObject({ variant: '', stock: 'false' })
  expect(choose({ ...supported, MODULES: 'true', NEEDS_STOCK: 'true' }).outputs).toMatchObject({
    variant: 'candidate',
    stock: 'true'
  })
  expect(choose({ ...supported, MODULES: 'true', NEEDS_STOCK: 'false' }).outputs).toMatchObject({
    variant: 'candidate',
    stock: 'false'
  })
  expect(
    choose({ ...supported, MODULES: 'true', NEEDS_STOCK: 'true', COMPANION_SUPPORTED: 'false' })
      .outputs
  ).toMatchObject({ variant: '', stock: 'false' })
  expect(
    choose({
      MODULES: 'false',
      NEEDS_STOCK: 'false',
      STOCK_SUPPORTED: '',
      COMPANION_SUPPORTED: '',
      STOCK_SHA: '',
      COMPANION_SHA: '',
      EXPECTED_SHA: sha
    }).outputs
  ).toMatchObject({ variant: '', stock: 'false' })
  const mismatched = choose({
    ...supported,
    MODULES: 'false',
    NEEDS_STOCK: 'false',
    STOCK_SHA: 'b'.repeat(40)
  })
  expect(mismatched.code).not.toBe(0)
  expect(mismatched.stdout).toContain('::error::')
  expect(mismatched.outputs.variant).toBeUndefined()
})

const releaseJavascript = parse(readFileSync('.github/workflows/release-javascript.yml', 'utf8'))
const releaseSource = releaseJavascript.jobs.bundle.steps.find((step) => step.id === 'source')
const supportSnippet = releaseSource.run
  .split("NODE'")[1]
  .split('\n')
  .slice(1)
  .join('\n')
  .split('\nNODE')[0]
function releaseSupported(options) {
  const dir = tempDir('release-support-')
  const pkg = { scripts: options.scripts }
  if (options.devDependencies) {
    pkg.devDependencies = options.devDependencies
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg))
  if (options.artifact !== null) {
    mkdirSync(join(dir, 'config/scripts'), { recursive: true })
    writeFileSync(join(dir, 'config/scripts/release-javascript-artifact.mjs'), options.artifact)
  }
  writeFileSync(join(dir, 'support.cjs'), supportSnippet)
  const result = runProcessSync({
    program: 'node',
    args: [join(dir, 'support.cjs')],
    cwd: dir,
    env: {
      ...process.env,
      DEV_BUILD: String(Boolean(options.dev)),
      EXPOSE_STORE: String(Boolean(options.expose)),
      NAMED_MAIN: String(Boolean(options.namedMain)),
      PART: options.part ?? ''
    }
  })
  expect(result.code, result.stdout).toBe(0)
  return result.stdout.trim()
}

it('detects legacy release sources before an incompatible part build', () => {
  expect(releaseSource.env.EXPOSE_STORE).toContain('inputs.expose_store')
  expect(releaseSource.env.PART).toContain('inputs.part')
  expect(releaseSource.env.DEV_BUILD).toContain('inputs.dev_build')
  const scripts = {
    'build:release:javascript': 'build',
    'build:release:host': 'host',
    'build:release:javascript:parallel': 'parallel'
  }
  const modern = 'QUIRKY_RELEASE_JAVASCRIPT_BUILD_IDENTITY exposeStore'
  const noStore = 'QUIRKY_RELEASE_JAVASCRIPT_BUILD_IDENTITY'
  const supported = (options) => releaseSupported({ scripts, ...options })
  expect(supported({ artifact: modern, expose: true, part: 'stock' })).toBe('supported=true')
  expect(supported({ artifact: noStore, expose: true, part: 'stock' })).toBe('supported=false')
  expect(supported({ artifact: noStore, part: 'companion' })).toBe('supported=true')
  expect(supported({ artifact: noStore, part: 'companion', namedMain: true })).toBe(
    'supported=false'
  )
  expect(supported({ artifact: `${noStore} named-main`, part: 'companion', namedMain: true })).toBe(
    'supported=true'
  )
  expect(supported({ artifact: null, part: 'stock' })).toBe('supported=false')
  expect(supported({ artifact: null, part: '' })).toBe('supported=true')
  expect(supported({ artifact: modern, dev: true, devDependencies: { tsrs: '1' } })).toBe(
    'supported=true'
  )
  expect(supported({ artifact: modern, dev: true })).toBe('supported=false')
  expect(releaseSupported({ artifact: modern, scripts: {} })).toBe('supported=false')
})

it('runs every packaged qualification stage exactly once across the parallel lanes', () => {
  const { lane } = packagedStartup.jobs['packaged-startup'].strategy.matrix
  const evaluate = compileAggregateExpression(`toJSON(${lane.replace(/^\$\{\{|\}\}$/g, '')})`, [
    'inputs'
  ])
  const lanes = (inputs) => JSON.parse(evaluate({ inputs }).coerceString())
  const serial = lanes({ module_experiment: true, trial: 'control' })
  const parallel = lanes({ module_experiment: true })
  const stages = (selected) => selected.flatMap((lane) => lane.stages).sort()

  expect(serial).toHaveLength(1)
  expect(new Set(stages(serial)).size).toBe(serial[0].stages.length)
  expect(stages(parallel)).toEqual(stages(serial))

  const conditions = packagedStartup.jobs['packaged-startup'].steps.map((step) => step.if ?? '')
  for (const stage of serial[0].stages.filter((name) => name !== 'stock')) {
    expect(
      conditions.some((condition) => condition.includes(`matrix.lane.stages, '${stage}'`)),
      stage
    ).toBe(true)
  }
  expect(lanes({ module_experiment: false })).toEqual([{ name: 'startup', stages: [] }])

  // opposite filters over the same specs: no test can be in both stages or in neither
  const { steps } = packagedStartup.jobs['packaged-startup']
  const [integration, beside] = ['module-integration', 'module-beside-overrides'].map((id) =>
    steps.find((step) => step.id === id)
  )
  expect(integration.env.SPECS).toBe(beside.env.SPECS)
  expect(integration.run).toContain('$SPECS --grep-invert @beside-overrides ')
  expect(beside.run).toContain('$SPECS --grep @beside-overrides ')
})
