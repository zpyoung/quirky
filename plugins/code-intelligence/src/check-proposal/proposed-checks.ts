import type { ConditionView, OperandView } from '../behavior/behavior-contract'
import { digestOf } from '../content-digest'
import type {
  AffectedStep,
  FailureCitation,
  FailureFlow,
  FailureFrame,
  FailureResult,
  FailureRetry,
  StepNote
} from '../failure/failure-contract'
import type { CheckKind, ProposedCheck, Statement } from './check-contract'

const MAX_NAMES = 8
const MAX_CONDITIONS = 4
const MAX_CITATIONS = 8
/** With what tests and changes add, this stays below what a scoped request may return. */
const MAX_PROPOSALS = 16

type Failure = Pick<FailureResult, 'fault' | 'flows' | 'frames' | 'retries' | 'steps'>

/** Everything the analysis says about one place where the step fails. */
type Reading = {
  flow: FailureFlow
  frames: FailureFrame[]
  retry: FailureRetry | null
  steps: AffectedStep[]
}
type Case = Pick<ProposedCheck, 'kind' | 'initial' | 'expect' | 'forbid'> & {
  cleanup?: Statement[]
  cites?: FailureCitation[]
}

function operandText(operand: OperandView): string {
  switch (operand.is) {
    case 'name':
      return operand.label
    case 'call':
      return `${operand.label}()`
    case 'number':
      return operand.label ?? String(operand.value)
    case 'constant':
      return operand.value
    default:
      return '…'
  }
}

/** A condition as the source has it. Text that the index only knows by its digest is left open. */
function conditionText({ join, terms, termsOmitted, runsWhen }: ConditionView): string {
  const not = (text: string, is: boolean) => (is ? `!(${text})` : text)
  const texts = terms.map(({ op, left, right, negated }) => ({
    text: right ? `${operandText(left)} ${op} ${operandText(right)}` : operandText(left),
    negated: negated === true
  }))
  const fails = runsWhen === 'fails'
  const [only] = texts
  if (only && texts.length === 1 && !termsOmitted) {
    return not(only.text, only.negated !== fails)
  }
  const between = join === 'any' ? ' || ' : join === 'mixed' ? ' … ' : ' && '
  const parts = texts.map(({ text, negated }) => not(text, negated))
  return not([...parts, ...(termsOmitted ? ['…'] : [])].join(between), fails)
}

function named(code: Statement['code'], names: readonly string[]): Statement[] {
  const unique = [...new Set(names)]
  const more = unique.length - MAX_NAMES
  return unique.length > 0
    ? [{ code, names: unique.slice(0, MAX_NAMES), ...(more > 0 ? { more } : {}) }]
    : []
}

const has = (note: StepNote) => (step: AffectedStep) => step.notes.includes(note)
const isIn =
  (...categories: AffectedStep['category'][]) =>
  (step: AffectedStep) =>
    categories.includes(step.category)

/** Steps of the functions the failure passes through. What those call in turn has names of its own. */
function namesOf(steps: readonly AffectedStep[], wanted: (step: AffectedStep) => boolean) {
  return steps.filter((step) => step.through.length === 0 && wanted(step)).map(({ name }) => name)
}

/** The same steps, with those that a call makes under the name of that call. */
function outerNamesOf(steps: readonly AffectedStep[], wanted: (step: AffectedStep) => boolean) {
  return steps.filter(wanted).map(({ through, name }) => through[0] ?? name)
}

/**
 * Steps that would be wrong without the answer. A name that also runs in the handler proves nothing,
 * and a function of this code with nothing behind it has no effect to miss.
 */
function wrongWithoutAnswer(steps: readonly AffectedStep[]): Statement[] {
  const elsewhere = new Set(
    steps.filter(({ category }) => category !== 'stopped').map(({ name }) => name)
  )
  const withEffects = new Set(steps.map(({ through }) => through[0]))
  const names = namesOf(steps, isIn('stopped')).filter(
    (name) => !elsewhere.has(name) && (withEffects.has(name) || name.includes('.'))
  )
  return named('stopped_runs', names)
}

function conditionsOf({ frames: [first] }: Reading): Statement[] {
  const conditions = (first?.conditions ?? []).filter(({ kind, terms }) => {
    return kind !== 'catch' && terms.length > 0
  })
  return conditions
    .slice(0, MAX_CONDITIONS)
    .map((condition) => ({ code: 'condition', names: [conditionText(condition)] }))
}

/** How often and how long the code tries again. An end that isn't there is a question, not an answer. */
function boundOf({ attempts, delay }: FailureRetry): Statement[] {
  const { state, value, label } = attempts
  const code = {
    capped: 'attempts_end',
    once: 'attempts_once',
    one_per_member: 'attempts_per_member',
    no_cap_found: 'attempts_decided'
  } as const
  return [
    {
      code: code[state],
      ...(value === undefined ? {} : { value }),
      ...(label === undefined ? {} : { label })
    },
    ...(delay.state === 'capped' || delay.state === 'fixed'
      ? [{ code: 'delay_capped' as const, ...(delay.ms === undefined ? {} : { value: delay.ms }) }]
      : [])
  ]
}

const usesTimer = ({ retry, steps }: Reading) =>
  retry?.form === 'timer' || steps.some(has('cancels'))

/** The request may have been carried out, so asking again is what has to be proved safe. */
function singleLaunch(reading: Reading, lost: boolean): Case {
  const { flow, steps } = reading
  const { name, repeatKey } = flow.failed
  return {
    kind: 'single_launch',
    initial: [{ code: lost ? 'done_unanswered' : 'may_be_done', names: [name] }],
    expect: [
      { code: 'one_launch', names: [name] },
      { code: 'reconcile_first', names: [name] },
      ...(repeatKey === undefined ? [] : [{ code: 'same_key' as const, label: repeatKey }])
    ],
    forbid: [{ code: 'second_launch', names: [name] }, ...wrongWithoutAnswer(steps)],
    cleanup: [{ code: 'close_request', names: [name] }]
  }
}

function persistentFailure({ steps }: Reading, retry: FailureRetry): Case {
  return {
    kind: 'persistent_failure',
    initial: [{ code: 'always_fails' }],
    expect: [
      ...boundOf(retry),
      ...named(
        'fallback_runs',
        namesOf(steps, ({ reason }) => reason === 'after_retries')
      )
    ],
    forbid: [...wrongWithoutAnswer(steps), { code: 'attempts_overlap' }],
    cites: retry.citations
  }
}

function laterSuccess({ steps }: Reading, retry: FailureRetry): Case {
  const waiting = steps.filter(has('retry_can_reach_it'))
  // A step with more conditions than the others may still not run after a success.
  const fewest = Math.min(...waiting.map(({ conditions }) => conditions.length))
  return {
    kind: 'later_success',
    initial: [{ code: 'fails_then_succeeds' }],
    expect: [
      { code: 'answer_used' },
      ...named(
        'steps_resume',
        namesOf(waiting, ({ conditions }) => conditions.length === fewest)
      ),
      ...(retry.form === 'timer' ? [{ code: 'pauses_reset' as const }] : [])
    ],
    forbid: [{ code: 'error_left' }],
    cites: retry.citations
  }
}

function timerCleanup({ steps }: Reading, retry: FailureRetry | null): Case {
  return {
    kind: 'timer_cleanup',
    initial: [{ code: 'always_fails' }],
    expect: [{ code: 'one_timer' }],
    forbid: [{ code: 'timer_left' }],
    cites: [
      ...(retry?.citations ?? []),
      ...steps.filter(has('cancels')).map(({ citation }) => citation)
    ]
  }
}

function statePreserved({ steps }: Reading): Case[] {
  const done = outerNamesOf(steps, has('effect_before_failure'))
  const changed = outerNamesOf(steps, isIn('recovered', 'affected'))
  if (done.length === 0 && changed.length === 0) {
    return []
  }
  return [
    {
      kind: 'state_preserved',
      initial: named('effects_done', done),
      expect: [...named('state_kept', [...done, ...changed]), { code: 'consent_kept' }],
      forbid: [{ code: 'asks_again' }],
      cites: steps
        .filter((step) => isIn('recovered', 'affected')(step) && step.kind !== 'call')
        .map(({ citation }) => citation)
    }
  ]
}

/** Without another attempt, either something takes over or whoever called hears of the failure. */
function failureContained({ flow, frames, steps }: Reading): Case {
  const { name } = flow.failed
  const fallback = named('fallback_runs', namesOf(steps, isIn('recovered')))
  const taken = fallback.length > 0 && frames.some(({ result }) => result === 'recovered')
  return {
    kind: 'failure_contained',
    initial: [{ code: 'always_fails' }],
    expect: taken ? fallback : [{ code: 'reaches_caller', names: [name] }],
    forbid: wrongWithoutAnswer(steps),
    cites: frames.flatMap(({ recoveries }) => recoveries.flatMap(({ citations }) => citations))
  }
}

function casesOf(reading: Reading, fault: Failure['fault']): Case[] {
  const { flow, retry } = reading
  return [
    ...(flow.remote === 'uncertain'
      ? [singleLaunch(reading, fault === 'lost_acknowledgement')]
      : []),
    ...(retry
      ? [persistentFailure(reading, retry), laterSuccess(reading, retry)]
      : [failureContained(reading)]),
    ...(usesTimer(reading) ? [timerCleanup(reading, retry)] : []),
    ...statePreserved(reading)
  ]
}

function distinct(citations: readonly FailureCitation[]): FailureCitation[] {
  const keyOf = ({ path, range }: FailureCitation) => [path, ...range].join(' ')
  return [...new Map(citations.map((one) => [keyOf(one), one])).values()].slice(0, MAX_CITATIONS)
}

/**
 * Two faults that leave the request in the same state ask for the same check, and so do two calls of
 * one function in another. An ID that named the index would make every refresh propose it again.
 */
function idOf(kind: CheckKind, { remote, failed }: FailureFlow): string {
  return digestOf(['check', kind, remote, failed.site.path, failed.site.symbol, failed.name])
}

function checkOf(one: Case, reading: Reading, fault: Failure['fault']): ProposedCheck {
  const { flow, retry, steps } = reading
  const { name, site, citation } = flow.failed
  const changed = outerNamesOf(steps, isIn('recovered', 'affected'))
  return {
    id: idOf(one.kind, flow),
    kind: one.kind,
    fault: { kind: fault, name, path: site.path, symbol: site.symbol, citation },
    initial: [{ code: 'calls', names: [name] }, ...conditionsOf(reading), ...one.initial],
    expect: one.expect,
    forbid: one.forbid,
    retry: retry && {
      form: retry.form,
      repeats: retry.repeats,
      attempts: retry.attempts,
      delay: retry.delay,
      citations: retry.citations
    },
    cleanup: [
      { code: 'stub_only' },
      ...(one.cleanup ?? []),
      ...(retry && retry.delay.state !== 'none_found' ? [{ code: 'clear_timers' as const }] : []),
      ...named('restore_state', changed)
    ],
    citations: distinct([citation, ...(one.cites ?? [])]),
    basis: 'hypothesis'
  }
}

/** The checks one failure asks for, without repeating one that means the same. */
export function proposedChecks(failure: Failure): { proposals: ProposedCheck[]; omitted: number } {
  const { fault, flows, frames, retries, steps } = failure
  const found = new Map<string, ProposedCheck>()
  for (const flow of flows) {
    const own = frames.filter((frame) => frame.flow === flow.id)
    const ids = new Set(own.map(({ id }) => id))
    const reading: Reading = {
      flow,
      frames: own,
      retry: retries.find(({ frame }) => ids.has(frame)) ?? null,
      steps: steps.filter(({ frame }) => ids.has(frame))
    }
    for (const one of casesOf(reading, fault)) {
      const check = checkOf(one, reading, fault)
      const known = found.get(check.id)
      found.set(
        check.id,
        known ? { ...known, citations: distinct([...known.citations, ...check.citations]) } : check
      )
    }
  }
  const proposals = [...found.values()]
  return {
    proposals: proposals.slice(0, MAX_PROPOSALS),
    omitted: Math.max(0, proposals.length - MAX_PROPOSALS)
  }
}
