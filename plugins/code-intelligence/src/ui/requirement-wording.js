import { proofWord } from './proof-wording.js'

/** What `confirmed` means here is where the code is, and never that it works. */
const STATUSES = {
  confirmed: 'Linked',
  proposed: 'Suggested',
  unresolved: 'Unresolved',
  stale: 'Out of date',
  unmapped: 'Not linked',
  unavailable: 'Not known',
  rejected: 'Rejected'
}

const REASONS = {
  scenario_changed: 'The approved scenario changed',
  scenario_gone: 'The scenario is no longer approved',
  requirement_changed: 'The approved text changed',
  requirement_retired: 'The requirement is no longer approved',
  code_changed: 'The code changed',
  code_gone: 'The code is gone',
  step_gone: 'The code no longer takes this step',
  test_changed: 'The test changed',
  several_candidates: 'More than one place fits',
  several_proposals: 'More than one suggestion is open',
  missing_code: 'No code does this yet',
  limit_reached: 'Checking this took too long',
  index_incomplete: 'The index is incomplete',
  evidence_outdated: 'The link comes from an older version',
  not_in_workspace: 'The link is for another workspace',
  not_indexed: "This workspace isn't indexed",
  mappings_unavailable: "The links can't be read",
  approval_unavailable: "The approval can't be read",
  tests_only: 'Only a test is linked'
}

const NOTICES = {
  source_advanced: 'The requirements were approved again after this link was made',
  requirement_changed: 'Something else in this requirement changed',
  moved: 'The code moved to {path}',
  rule_left_out: 'This version has no rule. Confirming it stops the check against recorded runs.'
}

const KINDS = { step: 'Step', range: 'Function', test: 'Test', missing: 'Missing code' }
const INTENTS = { deliver: 'To deliver', preserve: 'To preserve' }
const CONFIDENCES = {
  low: 'Low confidence',
  medium: 'Medium confidence',
  high: 'High confidence'
}

/** A program with the credentials of a device can open a panel too, so this never names a person. */
const EVENTS = {
  proposed: {
    agent: 'Suggested by an agent',
    desktop: 'Suggested in System Explorer on the Mac that has the workspace',
    'paired-device': 'Suggested in System Explorer on a paired device'
  },
  confirmed: {
    desktop: 'Confirmed in System Explorer on the Mac that has the workspace',
    'paired-device': 'Confirmed in System Explorer on a paired device'
  },
  rejected: {
    desktop: 'Rejected in System Explorer on the Mac that has the workspace',
    'paired-device': 'Rejected in System Explorer on a paired device'
  }
}

const APPROVALS = {
  'not-tracked': 'Requirements not tracked',
  'awaiting-approval': 'Waiting for approval',
  unsupported: 'Other version',
  unreadable: 'Not readable'
}

const UNREACHABLE = "Couldn't reach Code Intelligence. Try again."
const INDEX_GONE = 'This index was replaced. Search again to use the current one.'
const SELECT_CODE = 'Select a step, a handler or a place in the code first.'
const NO_HEIMDALL =
  "Heimdall isn't running on the Mac that has this project, so its requirements can't be read."
const NO_LONGER_APPROVED = 'This requirement is no longer approved.'
const NOT_IN_INDEX = "The index doesn't have this code any more. Select it again."
const TOO_SLOW = 'This took too long, so something can be missing.'

/** Why there is nothing to list. None of these says that a check failed. */
const GAPS = {
  no_workspace: 'This project has no workspace to index.',
  no_objectives:
    'This project has no objectives. The requirements that you approve for an objective in Heimdall appear here.',
  requirements_unavailable: NO_HEIMDALL,
  not_tracked: 'This objective runs without tracked requirements, so there is nothing to link.',
  awaiting_approval:
    'The first requirements of this objective still wait for your approval in Heimdall.',
  unsupported:
    "Another version of Quirky wrote the requirements of this objective, so they can't be read here.",
  unreadable: "The record of this objective is damaged, so its requirements can't be read.",
  not_indexed:
    "This workspace isn't indexed, so nobody can say which links still hold. Build the index to check them.",
  mappings_unavailable:
    "The links can't be read, so only the approved requirements are shown. No link was deleted.",
  nothing_selected: SELECT_CODE,
  selection_gone:
    'This code is gone in the version you are looking at, so nothing can be linked to it. Choose another step.',
  context_unavailable: 'This comparison is no longer available.',
  step_not_found: NOT_IN_INDEX,
  place_not_indexed: NOT_IN_INDEX,
  step_outside_function:
    "This step isn't inside a function, so it can't be linked. Choose another one.",
  requirement_unknown: NO_LONGER_APPROVED,
  scenario_unknown: NO_LONGER_APPROVED,
  limit_reached: TOO_SLOW,
  generation_unavailable: INDEX_GONE,
  answer_changed: 'This changed while it was read. Try again.'
}

const REFUSALS = {
  ...GAPS,
  approval_changed: 'The approved requirements changed. Read them again before you decide.',
  not_approved: 'This objective has no approved requirements now.',
  too_many_candidates: 'Too many places in the code look like this one. Choose another step.',
  too_many_mappings: "There is no room for another link, so this wasn't saved.",
  mappings_unavailable: "The links can't be read, so nothing was changed.",
  gap_unknown: 'This gap is no longer open. Choose again.',
  mapping_changed:
    'Somebody else decided about this link first. The list now shows what they said.',
  mapping_unknown: 'This link is no longer there.',
  choice_required: 'Choose which place is meant first.',
  not_current: "This link no longer fits the approval and the code, so it can't be confirmed.",
  limit_reached: 'This took too long, so nothing was changed. Try again.',
  no_rationale: 'Say why this code does it first.'
}

export const gapText = (reason, t) => t(GAPS[reason] ?? UNREACHABLE)
export const changeRefusalText = (reason, t) => t(REFUSALS[reason] ?? UNREACHABLE)

/** Approved text without a title is named by how it starts. */
const MAX_NAME = 80

const isDigest = (scenarioId) => scenarioId.startsWith('scenario:')
const shortId = (id) => (id.length > 12 ? id.slice(0, 8) : id)
const folderOf = (workspaceId) =>
  workspaceId.startsWith('folder:')
    ? null
    : workspaceId.slice(workspaceId.lastIndexOf('/') + 1).replace(/^worktree:/, '')

/** One that wasn't in the pages of the list is only known by its ID. */
export function objectiveText({ objectiveId, workspaceId, status, revision, ended }, t) {
  if (status === undefined) {
    return objectiveName(objectiveId, t)
  }
  return [
    shortId(objectiveId),
    workspaceId === null ? t('Workspace not available') : folderOf(workspaceId),
    status === 'approved' ? t('Approved, revision {revision}', { revision }) : t(APPROVALS[status]),
    ended ? t('Ended') : null
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Titles can quote the brief, and an objective without one is still told apart by its ID. */
export const objectiveName = (objectiveId, t) => t('Objective {id}', { id: shortId(objectiveId) })

export function rowName({ is, requirementId, scenarioId, title, scenario, rest }, t) {
  if (is !== 'link' && rest) {
    const [first] = rest.text.trimStart().split('\n', 1)
    const words = first.length > MAX_NAME ? `${first.slice(0, MAX_NAME)}…` : first
    return rest.reason === 'incomplete_scenario'
      ? `${requirementId} · ${t('Incomplete scenario')} · ${words}`
      : `${requirementId} · ${words}`
  }
  const id = scenarioId === null || isDigest(scenarioId) ? null : scenarioId
  // A title is only known while its scenario is approved.
  return [id, scenario?.title || title].filter(Boolean).join(' · ') || requirementId
}

/** A scenario in a few words, by its ID when the approved text gives it one. */
export function scenarioName({ scenarioId, title }) {
  const name = isDigest(scenarioId) && title ? title : scenarioId
  return name.length > MAX_NAME ? `${name.slice(0, MAX_NAME)}…` : name
}

export const statusWords = ({ status, reason }, t) => [
  t(STATUSES[status]),
  ...(reason in REASONS ? [t(REASONS[reason])] : [])
]

export function rowWords(row, t) {
  const count = row.links.length + row.linksOmitted
  const { evidence = row.whole?.evidence } = row
  const verdict = evidence ? proofWord(evidence, t) : null
  return [
    ...statusWords(row, t),
    ...(verdict ? [verdict] : []),
    ...(row.is === 'link' ? [objectiveName(row.objectiveId, t)] : []),
    ...(count > 0 ? [t('Links: {count}', { count })] : [])
  ]
}

export const requirementWords = ({ id, kind, required }, t) => [
  t('Requirement {id}', { id }),
  t(INTENTS[kind]),
  t(required ? 'Required' : 'Optional')
]

/** What a person confirms with a link that has a rule. */
export function ruleTexts({ expects, counts, status }, t) {
  if (!expects) {
    return []
  }
  const environments = expects.environments.join(', ')
  return [
    t(
      'Rule for recorded runs: each operation completes at most once here. Checked in runs of: {environments}.',
      { environments }
    ),
    ...(expects.steps ? [t('Its step manifest: {file}', { file: expects.steps })] : []),
    ...(status === 'confirmed' && !counts
      ? [t("Another confirmed version of this link counts, so this rule isn't checked.")]
      : [])
  ]
}

/** What a rejection changes about recorded runs, or null when it changes nothing. */
export function rejectedRuleText({ expects, counts, successor, reason }, language, t) {
  if (!counts || reason === 'not_in_workspace' || !(expects || successor?.expects)) {
    return null
  }
  if (!successor) {
    return t('After this, no rule of this link is checked against recorded runs.')
  }
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(
    successor.decidedAt
  )
  return [
    t('After this, the version confirmed on {date} counts again.', { date }),
    successor.expects
      ? t('Its rule: at most once, in runs of {environments}.', {
          environments: successor.expects.environments.join(', ')
        })
      : t("It has no rule, so recorded runs aren't checked.")
  ].join(' ')
}

/** The part of each status in the whole objective, and what was approved once and isn't now. */
export function countsText({ orphans, ...counts }, t) {
  return [
    ...Object.keys(STATUSES)
      .filter((status) => counts[status] > 0)
      .map((status) => `${t(STATUSES[status])}: ${counts[status]}`),
    ...(orphans > 0 ? [`${t('No longer approved')}: ${orphans}`] : [])
  ].join(' · ')
}

export function placeText({ path, symbol, leadsTo }) {
  const place = symbol ? `${symbol} (${path})` : path
  return leadsTo ? `${symbol} → ${leadsTo.symbol ?? leadsTo.name} (${path})` : place
}

/** Where a link points: the place that was chosen, or how many there are to choose from. */
export function linkName({ kind, alternatives, choice }, t) {
  const one = alternatives.length === 1 ? alternatives[0] : alternatives[choice ?? -1]
  if (!one) {
    return t('{count} possible places', { count: alternatives.length })
  }
  if (one.path === null) {
    return t('Not in the code yet')
  }
  return kind === 'missing' ? t('Near {place}', { place: placeText(one) }) : placeText(one)
}

export const linkWords = (link, t) => [
  t(KINDS[link.kind]),
  ...statusWords(link, t),
  t(CONFIDENCES[link.confidence])
]

export function noticeTexts({ notices, reason, alternatives, closedBy }, t) {
  const path = alternatives.find(({ now }) => now)?.now.path
  return [
    ...notices
      .filter((notice) => notice !== reason && (notice !== 'moved' || path))
      .map((notice) => t(NOTICES[notice], { path })),
    ...(closedBy ? [t('A confirmed link closed this gap')] : [])
  ]
}

export function eventText({ kind, actor, at }, language, t) {
  const time = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' })
  return `${time.format(at)} · ${t(EVENTS[kind][actor] ?? STATUSES[kind])}`
}
