import type { HarnessModuleMessages } from '@quirky/plugin-sdk/harness-bridge'
import { navigationResult } from './language-answer-text'

type Requests = HarnessModuleMessages['change-impact']['requests']
type Answer = Requests['ask']['result']
type Found = Extract<Answer, { status: 'ok' }>
type Step = Found['steps'][number]
type Refusal = Extract<Answer, { status: 'unavailable' }>
type Problems = Requests['problems']['result']
type Navigated = Requests['navigate']['result']
/** What the language server says about the call of a step, by the step's ID. */
export type Definitions = Map<string, Navigated>

/** Enough of an ID to name the step again. */
const ID_LENGTH = 12
const USES_SHOWN = 20
const PROBLEMS_SHOWN = 12
const ORDINARY = 'Use the code navigation tools, grep, find and read instead.'

const LIMITATION: Record<Refusal['reason'], string> = {
  'no-provider': `No plugin here can say what depends on this code. ${ORDINARY}`,
  'not-enabled': `The plugin that knows what depends on this code is off. ${ORDINARY}`,
  'not-granted': `The plugin that knows what depends on this code isn’t granted to this project, so nothing it said earlier can be read on. ${ORDINARY}`,
  outdated: `The Code Intelligence plugin here is too old to answer a chat. ${ORDINARY}`,
  'peer-unsupported': `This workspace is on another computer that this Quirky can’t index. ${ORDINARY}`,
  'workspace-unavailable': `Quirky can’t read this workspace now. ${ORDINARY}`,
  'not-indexed': `The workspace couldn’t be indexed. ${ORDINARY}`,
  'not-found':
    'The index has nothing at that start. Check the path and the exact name, such as Store.save for a member.',
  'no-edits':
    'No code here still has an edit you made in this chat with the edit or write tool. Give a path and symbol, or a contract, to start from.',
  'cursor-expired':
    'That answer can’t be read on: the source, the index or a grant changed since. Ask the question again.',
  failed: `The plugin couldn’t answer. ${ORDINARY}`
}

/** What a person sees while the model doesn't have the tools at all. */
export const STATUS_WITHOUT: Partial<Record<Refusal['reason'], string>> = {
  'no-provider': 'Change impact is off: it needs the Code Intelligence plugin',
  'not-enabled': 'Change impact is off: the Code Intelligence plugin isn’t on',
  'not-granted': 'Change impact is off: Code Intelligence has no grant for this project',
  outdated: 'Change impact is off: update the Code Intelligence plugin'
}

const KINDS: Record<string, string> = {
  entry: 'start',
  call: 'calls',
  may_dispatch: 'may call',
  callback: 'passes on',
  queued: 'runs later',
  declaration: 'declares',
  reference: 'imports'
}
const REASONS: Record<string, string> = {
  several_targets: 'the name has several targets',
  incomplete_candidates: 'the name may have more targets',
  member_name: 'only the member’s name matches',
  local_value: 'the target is a value set when the code runs',
  overridable: 'a subclass can replace the target',
  reassigned: 'the target can be replaced when the code runs',
  multiple_handlers: 'more than one handler is registered',
  multiple_providers: 'more than one plugin provides it',
  handler_not_found: 'no handler was found',
  computed_name: 'the name is put together when the code runs',
  dynamic_registration: 'it is registered when the code runs',
  receiver_unknown: 'nothing says who receives it'
}
const CHANGES: Record<Found['contracts'][number]['change'], string> = {
  added: 'new',
  removed: 'removed',
  signature: 'signature changed',
  through: 'uses something here that changed',
  body: 'signature unchanged, only its code changed'
}
const CHECKS: Record<Found['checks'][number]['how'], string> = {
  run: 'can run here',
  ci: 'runs in CI',
  skip: 'the project skips it',
  none: 'nothing says how to run it'
}

export const counted = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`
const section = (heading: string, lines: readonly string[]): string[] =>
  lines.length > 0 ? [heading, ...lines.map((line) => `  ${line}`)] : []
const at = (path: string, line: number | null): string => (line === null ? path : `${path}:${line}`)

function certainty({ status, reason, alternatives, before }: Step): string {
  const why = reason ? `: ${REASONS[reason] ?? reason.replaceAll('_', ' ')}` : ''
  return [
    ...(status === 'resolved' ? [] : [`; inferred, ${status}${why}`]),
    ...(alternatives.length > 0 ? [`; could also be ${alternatives.join(', ')}`] : []),
    ...(before ? ['; before your edits'] : [])
  ].join('')
}

/** What the server found for a call, which narrows it but never turns the step into a proven one. */
function definitionText(answer: Navigated | undefined): string {
  if (!answer) {
    return ''
  }
  if (answer.status === 'unavailable') {
    return '; the language server couldn’t say more'
  }
  const places = answer.locations.map((found) =>
    found.origin === 'source' ? at(found.path, found.range.startLine) : found.origin
  )
  return places.length > 0
    ? `; the language server finds ${[...new Set(places)].slice(0, 4).join(', ')}`
    : '; the language server finds no definition'
}

function stepLine(step: Step, definitions?: Definitions): string {
  const { id, direction, kind, at: place, cited, names, via, depth } = step
  const where = place ? at(place.path, cited?.path === place.path ? cited.line : place.line) : null
  const doing = KINDS[kind] ?? kind.replaceAll('_', ' ')
  const label = place
    ? `${place.symbol ?? 'top level'} (${place.surface})`
    : 'a target nobody can place'
  const said =
    direction === 'upstream'
      ? `${where ?? 'unknown'} ${label} ${doing} ${names ?? 'it'}`
      : direction === 'start'
        ? `${where ?? 'unknown'} ${label}`
        : `${cited ? at(cited.path, cited.line) : 'unknown'} ${doing} ${place ? `${label} at ${at(place.path, place.line)}` : `${names ?? 'something'}, ${label}`}`
  return `[${id.slice(0, ID_LENGTH)}] ${said}${via ? `; via ${via}` : ''}${depth > 1 ? `; ${depth} steps away` : ''}${certainty(step)}${definitionText(definitions?.get(id))}`
}

function problemLines(problems: Problems | null): string[] {
  if (!problems) {
    return []
  }
  const found = problems.files.flatMap((file) =>
    file.status === 'ok'
      ? file.introduced.map(
          ({ severity, code, message, range }) =>
            `${file.path}:${range.startLine}:${range.startColumn} ${severity} TS${code}: ${message.replaceAll('\n', ' ')}${file.compared === 'partly' ? ' (new as far as Quirky can tell)' : ''}`
        )
      : []
  )
  const checked = problems.files.filter(({ status }) => status === 'ok')
  const skipped = problems.files.length - checked.length + problems.unchecked
  return [
    ...section('New compiler errors since your edits:', found.slice(0, PROBLEMS_SHOWN)),
    ...(found.length > PROBLEMS_SHOWN ? [`  ${found.length - PROBLEMS_SHOWN} more.`] : []),
    ...(found.length === 0 && checked.length > 0
      ? [`No new compiler errors in the ${counted(checked.length, 'file')} checked.`]
      : []),
    ...(skipped > 0 ? [`${counted(skipped, 'file')} not checked for compiler errors.`] : [])
  ]
}

function ownerLines({ owners }: Found): string[] {
  switch (owners.status) {
    case 'none':
      return ['Owners: no ownership metadata covers this.']
    case 'unreadable':
      return ['Owners: the project’s ownership map couldn’t be read.']
    case 'known':
      return section(
        'Owners, from the project’s ownership map:',
        owners.mechanisms.map(
          ({ id, domain, rule, stale }) =>
            `${id} (${domain}): ${rule}${stale ? ' The map is older than the code.' : ''}`
        )
      )
  }
}

export function impactText(
  question: 'change_impact' | 'trace_flow',
  answer: Found,
  problems: Problems | null,
  definitions: Definitions
): string {
  const { provider, generation, contracts, steps, tests, checks, surfaces, gaps, offers } = answer
  const starts = contracts.length > 0 ? [] : steps.filter(({ direction }) => direction === 'start')
  const reached = steps.filter(({ direction }) => direction !== 'start')
  const totals = surfaces
    .filter(({ code }) => code > 0)
    .map(({ surface, code }) => `${surface} ${code}`)
  const heading = question === 'change_impact' ? 'Depends on it' : 'The flow'
  return [
    `From ${provider}, index ${generation.slice(0, ID_LENGTH)}. Suggestions, not test results or approvals.`,
    ...section(
      'Start:',
      starts.map((step) => stepLine(step, definitions))
    ),
    ...section(
      'What changed:',
      contracts.map(
        ({ path, line, symbol, change, exported }) =>
          `${at(path, line)} ${symbol}: ${CHANGES[change]}${exported ? '' : ' (not exported)'}`
      )
    ),
    ...(contracts.length + starts.length === 0
      ? ['What changed: no name that other code could use, and nothing inside one.']
      : []),
    ...(answer.contractsOmitted > 0 ? [`  ${answer.contractsOmitted} more changed.`] : []),
    ...problemLines(problems),
    ...(reached.length > 0
      ? section(
          `${heading}${totals.length > 0 ? ` (${totals.join(', ')})` : ''}:`,
          reached.map((step) => stepLine(step, definitions))
        )
      : [`${heading}: nothing in the index.`]),
    ...(answer.unaffected > 0
      ? [
          `${counted(answer.unaffected, 'other place')} ${answer.unaffected === 1 ? 'uses' : 'use'} code that still promises the same.`
        ]
      : []),
    ...(tests.length > 0 || question === 'trace_flow'
      ? section(
          'Likely tests, none of them run:',
          tests.map(
            ({ step, path, line, uses }) =>
              `${step ? `[${step.slice(0, ID_LENGTH)}] ` : ''}${at(path, line)} ${step ? `uses ${uses}` : `imports ${uses}; inferred`}`
          )
        )
      : ['Likely tests: none found.']),
    ...(answer.testsOmitted > 0 ? [`  ${answer.testsOmitted} more tests.`] : []),
    ...section(
      'Checks whose files these are, none of them run:',
      checks.map(({ id, title, how }) => `${id}: ${title}; ${CHECKS[how]}`)
    ),
    ...(question === 'trace_flow' && answer.owners.status === 'none' ? [] : ownerLines(answer)),
    ...section('Not in this answer:', gaps),
    ...(offers.length > 0
      ? [
          `The plugin also answers ${offers.join(', ')} for index ${generation}: find the tool by name.`
        ]
      : []),
    'Give a step ID as step to see everything it rests on.'
  ].join('\n')
}

export function moreText(page: Requests['more']['result']): string {
  if (page.status === 'unavailable') {
    return limitationText(page)
  }
  const { steps, cursor, remaining } = page
  return [
    ...steps.map((step) => stepLine(step)),
    cursor
      ? `${counted(remaining, 'more step')}: call again with cursor "${cursor}".`
      : 'That is everything.'
  ].join('\n')
}

export function detailText(found: Requests['expand']['result']): string {
  if (found.status === 'unavailable') {
    return limitationText(found)
  }
  const { step, citations, branches, effects, alternatives, alternativesOmitted } = found
  return [
    stepLine({ ...step, alternatives: [] }),
    ...section(
      'Cited:',
      citations.map(
        ({ role, path, line, endLine, version }) =>
          `${role} ${path}:${line}${endLine === line ? '' : `-${endLine}`} (version ${version.slice(0, ID_LENGTH)})`
      )
    ),
    ...section(
      'Only under:',
      branches.map(({ kind, line }) => `${kind} at line ${line}`)
    ),
    ...section(
      'Does:',
      effects.map(({ kind, name, line }) => `${kind} ${name} at line ${line}`)
    ),
    ...section('Could also be:', alternatives),
    ...(alternativesOmitted > 0 ? [`  ${alternativesOmitted} more.`] : [])
  ].join('\n')
}

export function limitationText(
  answer: Exclude<Answer, Found> | { status: 'unreachable'; code: string }
): string {
  switch (answer.status) {
    case 'building':
      return `The workspace is still being indexed${answer.total > 0 ? ` (${answer.done} of ${answer.total})` : ''}. Ask again to go on, or do other work first.`
    case 'unavailable':
      return answer.detail
        ? `${LIMITATION[answer.reason]} (${answer.detail.replaceAll('_', ' ')})`
        : LIMITATION[answer.reason]
    case 'unreachable':
      return answer.code === 'module-off'
        ? `Change impact was turned off in this chat. ${ORDINARY}`
        : `Quirky could not be asked (${answer.code}). ${ORDINARY}`
  }
}

/** The uses a language server knows of, for when no index can answer. */
export function usesText(answer: Navigated): string | null {
  if (answer.status === 'unavailable') {
    return null
  }
  const locations = answer.locations.slice(0, USES_SHOWN)
  const { text } = navigationResult('references', {
    ...answer,
    locations,
    omitted: answer.omitted + answer.locations.length - locations.length
  })
  return `Direct uses only, from the language server. Tests, messages and code further away are not followed.\n${text}`
}
