import { readFileSync } from 'node:fs'
import { Evaluator, Lexer, Parser, data } from '@actions/expressions'
import { parse } from 'yaml'

export const aggregateWorkflow = parse(readFileSync('.github/workflows/pr.yml', 'utf8'))
export const aggregateJob = aggregateWorkflow.jobs.verify
export const aggregateShell = aggregateJob.steps.find(
  (step) => step.name === 'Require successful checks'
)
export const aggregateSelectors = [
  'static_analysis',
  'typecheck',
  'test',
  'workflow_contracts',
  'darwin',
  'rust_native',
  'cross-version-wire',
  'mobile-web-shell-native',
  'storybook-alignment',
  'storybook_typecheck',
  'server',
  'mobile',
  'pack',
  'cli',
  'lock',
  'compiler',
  'startup',
  'modules',
  'updater',
  'chat',
  'removal',
  'rendered',
  'localization',
  'extraction',
  'quirkyd_browser',
  'visual',
  'registration',
  'mobile_ci_tools',
  'mobile_dependencies'
]
export const aggregateRequiredJobs = aggregateJob.needs.filter((job) => job !== 'code_paths')
export const aggregateSource = 'a'.repeat(40)

export function compileAggregateExpression(expression, contexts = ['needs']) {
  const source = expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '')
  const functions = [{ name: 'cancelled', minArgs: 0, maxArgs: 0 }]
  const ast = new Parser(new Lexer(source).lex().tokens, contexts, functions).parse()
  return (context, cancelled = false) =>
    new Evaluator(
      ast,
      JSON.parse(JSON.stringify(context), data.reviver),
      new Map([['cancelled', { ...functions[0], call: () => new data.BooleanData(cancelled) }]])
    ).evaluate()
}

export const aggregateShouldRun = compileAggregateExpression(aggregateJob.if, ['needs', 'github'])

export function aggregateNeeds(selected = 'true', overrides = {}) {
  const outputs = {
    source: aggregateSource,
    base: 'b'.repeat(40),
    head: 'c'.repeat(40),
    plan_id: '31',
    ...Object.fromEntries(aggregateSelectors.map((job) => [job, selected])),
    mobile_ci_tools: 'false',
    storybook_typecheck: 'false',
    ...overrides
  }
  const needs = { code_paths: { result: 'success', outputs } }
  for (const name of aggregateRequiredJobs) {
    const job = aggregateWorkflow.jobs[name]
    const selectedJob = compileAggregateExpression(job.if)({ needs }).coerceString() === 'true'
    needs[name] = { result: selectedJob ? 'success' : 'skipped', outputs: {} }
    if (name === 'test' && selectedJob && outputs.workflow_contracts === 'true') {
      needs[name].outputs.verified_contract_plan = needs.unit_plan.outputs.plan_sha256
    }
    if (name === 'unit_plan' && selectedJob) {
      needs[name].outputs = {
        plan_source_sha: aggregateSource,
        plan_base_sha: outputs.base,
        plan_sha256: 'd'.repeat(64),
        plan_artifact_id: '71',
        workflow_contracts: outputs.workflow_contracts
      }
    }
  }
  return needs
}
