import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { sha256 } from '../content-digest'
import { LOOP_STEPS, type loopBinding } from './interrupted-loop'
import { LOOP_SESSION, LOOP_WORKSPACE } from './interrupted-loop-workspace'
import { exportOf, recordedBy, recordedSpan, spanId, TRACE_ID } from './recorded-spans'

const files = z.record(z.string(), z.array(z.string()))
const span = z.strictObject({
  sequence: z.int(),
  operation: z.string().optional(),
  step: z.string().optional(),
  status: z.enum(['ok', 'error', 'unset']),
  trace: z.int().default(1),
  parent: z.int().optional(),
  links: z.array(z.int()).default([]),
  /** A function in a file of the workspace. */
  source: z.strictObject({ path: z.string(), symbol: z.string() }).optional(),
  /** A place in what was built, with the map that leads back from it. */
  built: z
    .strictObject({ file: z.string(), map: z.string(), line: z.int(), column: z.int() })
    .optional()
})
const program = z.strictObject({
  instance: z.string().default('only'),
  expected: z.int(),
  sampling: z.number().default(1),
  spans: z.array(span)
})
const driftCase = z.strictObject({
  id: z.int(),
  covers: z.string(),
  /** What really happened. The truth is decided from this alone. */
  description: z.string(),
  /** What the index, the rule and the run show of it. */
  evidence: z.string(),
  /** Decided by somebody who hadn't seen `expected`. */
  truth: z.enum(['conflict', 'no_conflict']),
  /** Their reason. */
  why: z.string(),
  /** Files that were otherwise when a person confirmed the rule. */
  confirmedFiles: files.default({}),
  /** Files that are otherwise in the version of the run. */
  files: files.default({}),
  /** Files of that version with a second one that has the same text. */
  copied: z.record(z.string(), z.string()).default({}),
  /** The approved text now, when it isn't the one that the rule was confirmed for. */
  scenario: z.string().optional(),
  linked: z
    .strictObject({ path: z.string(), symbol: z.string() })
    .default({ path: LOOP_SESSION, symbol: 'sendAgentPrompt' }),
  steps: z
    .array(z.strictObject({ id: z.string(), path: z.string(), symbol: z.string() }))
    .optional(),
  /** The rule names no step manifest. */
  withoutSteps: z.boolean().default(false),
  environment: z.string().default('ci'),
  commit: z.string().default('a'.repeat(40)),
  erased: z.boolean().default(false),
  /** One of the exports beside this file instead of `programs`. */
  recorded: z.enum(['recovered', 'failed', 'duplicated']).optional(),
  programs: z.array(program).default([]),
  expected: z.strictObject({
    result: z.enum(['counterexample', 'none_seen', 'unknown']),
    doubts: z.array(z.string()),
    repeated: z.array(z.strictObject({ operation: z.string(), completions: z.int() })).default([]),
    /** The rule was confirmed for another version of the function. */
    earlierCode: z.boolean().default(false)
  })
})
export type DriftCase = z.output<typeof driftCase>

/** The frozen set. Its results describe these cases, not how often a finding is right. */
export const DRIFT_CASES: DriftCase[] = z
  .array(driftCase)
  .parse(JSON.parse(readFileSync(join(import.meta.dirname, 'drift-cases.json'), 'utf8')))

const textOf = (some: Record<string, string[]>): Record<string, string> =>
  Object.fromEntries(Object.entries(some).map(([path, lines]) => [path, lines.join('\n')]))

export function filesOf(one: DriftCase): {
  confirmed: Record<string, string>
  now: Record<string, string>
} {
  const now: Record<string, string> = { ...LOOP_WORKSPACE, ...textOf(one.files) }
  for (const [path, copy] of Object.entries(one.copied)) {
    now[copy] = now[path]!
  }
  return { confirmed: { ...LOOP_WORKSPACE, ...textOf(one.confirmedFiles) }, now }
}

export const stepsOf = ({ steps }: DriftCase): string =>
  steps ? JSON.stringify({ version: 1, steps }) : LOOP_STEPS

const traceOf = (number: number): string => (number === 1 ? TRACE_ID : String(number).repeat(32))
const CODES = { ok: 1, error: 2, unset: 0 }

/** The programs of a case, as an exporter writes them. */
export function exportOfCase(
  one: DriftCase,
  { source, environment, run, build }: ReturnType<typeof loopBinding>
): string {
  const { now } = filesOf(one)
  const manifest = sha256(stepsOf(one))
  return exportOf(
    ...one.programs.map(({ instance, expected, sampling, spans }) =>
      recordedBy(
        spans.map(
          ({ sequence, operation, step, status, trace, parent, links, source: at, built }) =>
            recordedSpan(
              sequence,
              {
                'quirky.operation.id': operation,
                'quirky.step.id': step,
                'quirky.source.digest': at ? sha256(now[at.path]!) : built && sha256(built.file),
                'quirky.source.symbol': at?.symbol,
                'quirky.source.line': built?.line,
                'quirky.source.column': built?.column,
                'quirky.source.map': built && sha256(built.map)
              },
              {
                traceId: traceOf(trace),
                status: { code: CODES[status] },
                ...(parent === undefined ? {} : { parentSpanId: spanId(parent) }),
                links: links.map((link) => ({ traceId: traceOf(trace), spanId: spanId(link) }))
              }
            )
        ),
        {
          'service.instance.id': instance,
          'quirky.coverage.expected': expected,
          'quirky.sampling.ratio': sampling,
          'quirky.steps.digest': manifest,
          'service.name': source,
          'deployment.environment.name': environment,
          'quirky.run.id': run,
          'quirky.build.digest': build.digest
        }
      )
    )
  )
}
