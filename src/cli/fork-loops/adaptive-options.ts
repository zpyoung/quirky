import { resolve } from 'node:path'
import {
  ADAPTIVE_LOOP_VERSION,
  AdaptiveLoopConfigSchema,
  OBJECTIVE_METRIC_ID,
  tradeoffMetrics,
  type AcceptanceSignal,
  type AdaptiveLoopConfig,
  type HardConstraint,
  type LoopObjective,
  type LoopTradeoffs,
  type ObjectiveMetric
} from '../../shared/fork-loops/adaptive-objective'
import type { LoopRubric } from '../../shared/fork-loops/loop-rubric'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { readNodeFileWithinLimit } from '../../shared/node-bounded-file-reader'
import { readStdinBytes } from '../flag-or-stdin-payload'
import {
  getOptionalNumberFlag,
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag
} from '../flags'
import { RuntimeClientError } from '../runtime/types'
import { LOOP_RUBRIC_FLAGS, readRubricOption } from './rubric-options'
import { LOOP_TRADEOFF_FLAGS, readTradeoffsOption } from './tradeoff-options'

type Flags = Map<string, string | boolean>
type GoalKind = LoopObjective['kind']

const GOALS: readonly GoalKind[] = ['complete', 'improve', 'maintain']
const METRIC_FLAGS = ['metric', 'unit']
const GOAL_ONLY_FLAGS: Record<GoalKind, readonly string[]> = {
  complete: LOOP_RUBRIC_FLAGS,
  improve: [
    ...METRIC_FLAGS,
    'better',
    'min-change',
    'target',
    'no-target',
    ...LOOP_RUBRIC_FLAGS,
    ...LOOP_TRADEOFF_FLAGS
  ],
  maintain: [...METRIC_FLAGS, 'healthy-min', 'healthy-max', 'sample-every']
}

export const LOOP_GOAL_VALUE_FLAGS: string[] = [
  'objective',
  ...METRIC_FLAGS,
  'better',
  'min-change',
  'target',
  'healthy-min',
  'healthy-max',
  'sample-every',
  'constraint',
  'objective-file'
]
/** Switches, so a command that accepts them also lists them in `booleanFlags`. */
export const LOOP_GOAL_EDIT_SWITCHES: string[] = ['standard', 'no-target', 'no-constraints']

const DONE_FLAGS = [
  'check',
  'check-timeout',
  'check-when',
  'evaluator',
  'no-check',
  'no-evaluator'
] as const
const DEFAULT_TIMEOUT_SECONDS = 300
const DEFAULT_SAMPLE_EVERY_MINUTES = 60
const GOAL_FILE_MAX_BYTES = 256 * 1024
const PROBLEMS_SHOWN = 5

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

/** The explicitly selected separate rubric judge, or the stored one when the flag is absent. */
function rubricAssessorFrom(
  flags: Flags,
  stored: AdaptiveLoopConfig['assessor']
): AdaptiveLoopConfig['assessor'] {
  const value = getOptionalStringFlag(flags, 'rubric-assessor')
  if (value === undefined) {
    return stored
  }
  if (value === 'claude' || value === 'codex') {
    return value
  }
  throw invalid('--rubric-assessor needs claude or codex')
}

function readSwitch(flags: Flags, name: string): boolean {
  const value = flags.get(name)
  if (value === undefined || typeof value === 'boolean') {
    return value === true
  }
  if (value === 'true' || value === 'false') {
    return value === 'true'
  }
  throw invalid(`--${name} is a switch and takes no value`)
}

function nextId(prefix: string, taken: Set<string>): string {
  let index = 1
  while (taken.has(`${prefix}-${index}`)) {
    index += 1
  }
  taken.add(`${prefix}-${index}`)
  return `${prefix}-${index}`
}

function parseGoal(value: unknown, source: string): AdaptiveLoopConfig {
  const parsed = AdaptiveLoopConfigSchema.safeParse(value)
  if (parsed.success) {
    return parsed.data
  }
  const problems = parsed.error.issues
    .slice(0, PROBLEMS_SHOWN)
    .map(({ path, message }) => `${path.join('.') || 'the goal'}: ${message}`)
  throw invalid(`${source} is not a usable goal. ${problems.join('; ')}`)
}

async function readGoalFile(path: string, cwd: string): Promise<AdaptiveLoopConfig> {
  const source = path === '-' ? 'The goal on stdin' : `The --objective-file at ${path}`
  let value: unknown
  try {
    const text =
      path === '-'
        ? (await readStdinBytes('goal')).toString('utf8')
        : (
            await readNodeFileWithinLimit(resolve(cwd, path), GOAL_FILE_MAX_BYTES, {
              regularFileOnly: true
            })
          ).buffer.toString('utf8')
    value = JSON.parse(text)
  } catch (error) {
    throw invalid(
      `${source} could not be read: ${error instanceof SyntaxError ? 'it is not valid JSON' : String(error)}`
    )
  }
  return parseGoal(value, source)
}

function metricFrom(flags: Flags, stored: ObjectiveMetric | undefined): ObjectiveMetric {
  const command = getOptionalStringFlag(flags, 'metric') ?? stored?.command
  const unit = getOptionalStringFlag(flags, 'unit') ?? stored?.unit
  if (command === undefined || unit === undefined) {
    throw invalid('This goal needs --metric <command> and --unit <unit>')
  }
  return { timeoutSeconds: DEFAULT_TIMEOUT_SECONDS, ...stored, command, unit }
}

function improveFrom(
  flags: Flags,
  stored: LoopObjective | undefined,
  rubric: LoopRubric | null | undefined,
  requestedTradeoffs: LoopTradeoffs | null | undefined
): LoopObjective {
  const before = stored?.kind === 'improve' ? stored : undefined
  const better = getOptionalStringFlag(flags, 'better')
  if (better !== undefined && better !== 'higher' && better !== 'lower') {
    throw invalid('--better must be one of: higher, lower')
  }
  const direction =
    better === undefined ? before?.direction : better === 'higher' ? 'increase' : 'decrease'
  const minimumChange = getOptionalNumberFlag(flags, 'min-change') ?? before?.minimumChange
  if (direction === undefined || minimumChange === undefined) {
    throw invalid('An improve goal needs --better higher|lower and --min-change <n>')
  }
  const target = getOptionalNumberFlag(flags, 'target')
  const clearsTarget = readSwitch(flags, 'no-target')
  if (clearsTarget && target !== undefined) {
    throw invalid('--no-target cannot be combined with --target')
  }
  const nextTarget = clearsTarget ? undefined : (target ?? before?.target)
  const comparison = rubric === undefined ? before?.comparison : rubric
  const tradeoffs = requestedTradeoffs === undefined ? before?.tradeoffs : requestedTradeoffs
  return {
    kind: 'improve',
    metric: metricFrom(flags, before?.metric),
    direction,
    minimumChange,
    ...(nextTarget === undefined ? {} : { target: nextTarget }),
    ...(tradeoffs ? { tradeoffs } : {}),
    ...(comparison ? { comparison: { ...comparison, pairwise: true } } : {})
  }
}

function maintainFrom(flags: Flags, stored: LoopObjective | undefined): LoopObjective {
  const before = stored?.kind === 'maintain' ? stored : undefined
  const min = getOptionalNumberFlag(flags, 'healthy-min') ?? before?.healthy.min
  const max = getOptionalNumberFlag(flags, 'healthy-max') ?? before?.healthy.max
  if (min === undefined && max === undefined) {
    throw invalid('A maintain goal needs --healthy-min <n>, --healthy-max <n> or both')
  }
  return {
    kind: 'maintain',
    metric: metricFrom(flags, before?.metric),
    healthy: {
      ...(min === undefined ? {} : { min }),
      ...(max === undefined ? {} : { max })
    },
    sampleEveryMinutes:
      getOptionalPositiveIntegerFlag(flags, 'sample-every') ??
      before?.sampleEveryMinutes ??
      DEFAULT_SAMPLE_EVERY_MINUTES,
    recovery: before?.recovery ?? { consecutiveSamples: 1 }
  }
}

function onlySignal(
  signals: readonly AcceptanceSignal[],
  kind: AcceptanceSignal['probe']['kind']
): AcceptanceSignal | undefined {
  const matches = signals.filter(({ probe }) => probe.kind === kind)
  if (matches.length > 1) {
    throw invalid(
      `This goal has ${matches.length} signals of that kind, so a flag can't name one. Edit the JSON from \`loop show --json\` and pass it with --objective-file`
    )
  }
  return matches[0]
}

function replaceSignal(
  signals: readonly AcceptanceSignal[],
  before: AcceptanceSignal | undefined,
  next: AcceptanceSignal | null
): AcceptanceSignal[] {
  const kept = signals.map((signal) => (signal === before ? next : signal))
  return [...kept, ...(before ? [] : [next])].flatMap((signal) => signal ?? [])
}

function checkSignal(
  flags: Flags,
  signals: readonly AcceptanceSignal[],
  taken: Set<string>
): AcceptanceSignal[] {
  const command = getOptionalStringFlag(flags, 'check')
  const timeoutSeconds = getOptionalPositiveIntegerFlag(flags, 'check-timeout')
  const runWhen = getOptionalStringFlag(flags, 'check-when')
  const clears = readSwitch(flags, 'no-check')
  if (runWhen !== undefined && runWhen !== 'every-iteration' && runWhen !== 'on-claim') {
    throw invalid('--check-when must be one of: every-iteration, on-claim')
  }
  const changes = command !== undefined || timeoutSeconds !== undefined || runWhen !== undefined
  if (!clears && !changes) {
    return [...signals]
  }
  if (clears && changes) {
    throw invalid('--no-check cannot be combined with --check, --check-timeout, or --check-when')
  }
  const before = onlySignal(signals, 'command')
  if (clears) {
    return replaceSignal(signals, before, null)
  }
  const stored = before?.probe.kind === 'command' ? before.probe : undefined
  const nextCommand = command ?? stored?.command
  if (nextCommand === undefined) {
    throw invalid('--check-timeout and --check-when need --check')
  }
  return replaceSignal(signals, before, {
    ...(before ?? { id: nextId('check', taken), required: true }),
    runWhen: runWhen ?? before?.runWhen ?? 'every-iteration',
    probe: {
      kind: 'command',
      command: nextCommand,
      timeoutSeconds: timeoutSeconds ?? stored?.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS
    }
  })
}

function conditionSignal(
  flags: Flags,
  signals: readonly AcceptanceSignal[],
  taken: Set<string>
): AcceptanceSignal[] {
  const condition = getOptionalStringFlag(flags, 'evaluator')
  const clears = readSwitch(flags, 'no-evaluator')
  if (clears && condition !== undefined) {
    throw invalid('--no-evaluator cannot be combined with --evaluator')
  }
  if (!clears && condition === undefined) {
    return [...signals]
  }
  const before = onlySignal(signals, 'evaluator')
  return replaceSignal(
    signals,
    before,
    condition === undefined
      ? null
      : {
          ...(before ?? {
            id: nextId('condition', taken),
            required: true,
            runWhen: 'every-iteration'
          }),
          probe: { kind: 'evaluator', condition }
        }
  )
}

function rubricSignal(
  rubric: LoopRubric | null | undefined,
  signals: readonly AcceptanceSignal[],
  taken: Set<string>
): AcceptanceSignal[] {
  if (rubric === undefined) {
    return [...signals]
  }
  const before = onlySignal(signals, 'rubric')
  return replaceSignal(
    signals,
    before,
    rubric && {
      ...(before ?? { id: nextId('rubric', taken), required: true, runWhen: 'every-iteration' }),
      probe: { kind: 'rubric', rubric }
    }
  )
}

/** A Standard loop's done check, as the required signals it becomes when the loop gets a goal. */
function signalsOfDone(done: LoopConfig['done'], taken: Set<string>): AcceptanceSignal[] {
  return [
    ...(done.check
      ? [
          {
            id: nextId('check', taken),
            required: true,
            runWhen: done.check.runWhen,
            probe: {
              kind: 'command' as const,
              command: done.check.command,
              timeoutSeconds: done.check.timeoutSeconds
            }
          }
        ]
      : []),
    ...(done.evaluator
      ? [
          {
            id: nextId('condition', taken),
            required: true,
            runWhen: 'every-iteration' as const,
            probe: { kind: 'evaluator' as const, condition: done.evaluator.condition }
          }
        ]
      : [])
  ]
}

function constraintsFrom(
  flags: Flags,
  stored: readonly HardConstraint[],
  taken: Set<string>
): HardConstraint[] {
  const commands = [...new Set(getRepeatedStringFlag(flags, 'constraint'))]
  if (readSwitch(flags, 'no-constraints')) {
    if (commands.length > 0) {
      throw invalid('--no-constraints cannot be combined with --constraint')
    }
    return []
  }
  if (commands.length === 0) {
    return [...stored]
  }
  return [
    ...commands.map(
      (command) =>
        stored.find(({ probe }) => probe.kind === 'command' && probe.command === command) ?? {
          id: nextId('constraint', taken),
          probe: { kind: 'command' as const, command, timeoutSeconds: DEFAULT_TIMEOUT_SECONDS }
        }
    ),
    ...stored.filter(({ probe }) => probe.kind === 'metric')
  ]
}

function goalKindFrom(flags: Flags, stored: AdaptiveLoopConfig | null): GoalKind | null {
  const requested = getOptionalStringFlag(flags, 'objective')
  if (requested === undefined) {
    return stored?.objective.kind ?? null
  }
  const kind = GOALS.find((goal) => goal === requested)
  if (kind === undefined) {
    throw invalid(`--objective must be one of: ${GOALS.join(', ')}`)
  }
  return kind
}

function rejectOtherGoalsFlags(flags: Flags, kind: GoalKind): void {
  const allowed = new Set(GOAL_ONLY_FLAGS[kind])
  for (const goal of GOALS) {
    const misplaced = GOAL_ONLY_FLAGS[goal].find((flag) => flags.has(flag) && !allowed.has(flag))
    if (misplaced !== undefined) {
      const owners = GOALS.filter((owner) => GOAL_ONLY_FLAGS[owner].includes(misplaced))
      throw invalid(`--${misplaced} needs --objective ${owners.join(' or ')}`)
    }
  }
  const misplacedDone = kind === 'complete' ? undefined : DONE_FLAGS.find((flag) => flags.has(flag))
  if (misplacedDone !== undefined) {
    throw invalid(`--${misplacedDone} does not apply to an objective of ${kind}; use --constraint`)
  }
}

export type LoopGoalSource = {
  cwd: string
  isQueue: boolean
  /** The loop being edited; absent when one is being created. */
  current?: Pick<LoopConfig, 'adaptive' | 'done'>
}

/** The goal to set, null to return the loop to Standard, or undefined when no flag asks for one. */
export async function readAdaptiveOptions(
  flags: Flags,
  { cwd, isQueue, current }: LoopGoalSource
): Promise<AdaptiveLoopConfig | null | undefined> {
  const goalFlags = [
    ...LOOP_GOAL_VALUE_FLAGS,
    'no-target',
    'no-constraints',
    ...LOOP_RUBRIC_FLAGS,
    ...LOOP_TRADEOFF_FLAGS
  ].filter((flag) => flags.has(flag))
  if (readSwitch(flags, 'standard')) {
    if (goalFlags.length > 0) {
      throw invalid(`--standard cannot be combined with --${goalFlags[0]}`)
    }
    return null
  }
  const touchesDone = DONE_FLAGS.some((flag) => flags.has(flag))
  if (goalFlags.length === 0 && !(current?.adaptive && touchesDone)) {
    return undefined
  }
  const parsedStored = current?.adaptive && AdaptiveLoopConfigSchema.safeParse(current.adaptive)
  if (parsedStored && !parsedStored.success) {
    throw invalid(
      "This loop's goal has settings this version of Quirky doesn't know. Update Quirky, then edit it."
    )
  }
  const stored = parsedStored ? parsedStored.data : null
  const file = getOptionalStringFlag(flags, 'objective-file')
  if (file !== undefined) {
    const other = [...goalFlags, ...DONE_FLAGS.filter((flag) => flags.has(flag))].find(
      (flag) => flag !== 'objective-file'
    )
    if (other !== undefined) {
      throw invalid(`--objective-file replaces the whole goal, so it can't be used with --${other}`)
    }
    return readGoalFile(file, cwd)
  }
  const kind = goalKindFrom(flags, stored)
  if (kind === null) {
    throw invalid(`--${goalFlags[0]} needs --objective complete|improve|maintain`)
  }
  rejectOtherGoalsFlags(flags, kind)

  const taken = new Set([
    OBJECTIVE_METRIC_ID,
    ...(stored?.objective.kind === 'complete' ? stored.objective.signals : []).map(({ id }) => id),
    ...tradeoffMetrics(stored?.objective).map(({ id }) => id),
    ...(stored?.constraints ?? []).map(({ id }) => id)
  ])
  const constraints = constraintsFrom(flags, stored?.constraints ?? [], taken)
  const rubric = await readRubricOption(flags, cwd)
  const assessor = rubricAssessorFrom(flags, stored?.assessor)
  let objective: LoopObjective
  if (kind === 'complete') {
    const before = stored?.objective.kind === 'complete' ? stored.objective : undefined
    const initial = before?.signals ?? signalsOfDone(current?.done ?? {}, taken)
    const checked = conditionSignal(flags, checkSignal(flags, initial, taken), taken)
    const signals = rubricSignal(rubric, checked, taken)
    if (!signals.some(({ required }) => required)) {
      throw invalid('A complete goal needs --check, --evaluator or --rubric-file')
    }
    objective = { ...before, kind: 'complete', signals }
  } else {
    objective =
      kind === 'improve'
        ? improveFrom(flags, stored?.objective, rubric, await readTradeoffsOption(flags, cwd))
        : maintainFrom(flags, stored?.objective)
  }
  // neither a goal that never finishes nor one that compares whole results is about one queue item
  const canProveItems =
    objective.kind === 'complete' ||
    (objective.kind === 'improve' &&
      objective.target !== undefined &&
      tradeoffMetrics(objective).length === 0)
  const wantsItems = stored ? stored.evidenceScope === 'queue-item' : isQueue
  return parseGoal(
    {
      version: ADAPTIVE_LOOP_VERSION,
      evidenceScope: canProveItems && wantsItems ? 'queue-item' : 'loop',
      objective,
      ...(constraints.length > 0 ? { constraints } : {}),
      ...(assessor === undefined ? {} : { assessor })
    },
    'The goal these flags describe'
  )
}

/** An adaptive loop has no done check of its own, so the flags for one describe its goal instead. */
export function withoutDoneFlags(flags: Flags): Flags {
  return new Map([...flags].filter(([name]) => !DONE_FLAGS.some((flag) => flag === name)))
}
