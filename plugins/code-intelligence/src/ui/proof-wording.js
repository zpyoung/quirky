/** The words that Heimdall itself uses for these. */
const VERDICTS = {
  met: 'Verified',
  partial: 'Partly met',
  missing: 'Not met',
  unverified: 'Not verified'
}

/** Why a requirement isn't verified, by the reasons that every answer about gaps shares. */
const REASONS = {
  no_review: 'No independent review has looked at this yet.',
  files_changed: 'The files it looked at changed.',
  changed_during_review:
    'Files changed while the review ran, so its answer covers no version of them.',
  check_changed: 'What the review had to check changed.',
  review_setup_changed: "The review's instructions or gates changed.",
  other_machine: 'It ran on another kind of machine.',
  text_changed: 'The approved text changed.',
  corrected_since: 'A correction was applied after this review.',
  reviewer_unsure: "The reviewer looked at the current files and couldn't tell.",
  withdrawn: 'This result was withdrawn.',
  unknown: "The verifier gave a reason this panel doesn't know."
}

const CONTRADICTIONS = {
  partial: 'A review of the current files found this partly met.',
  missing: 'A review of the current files found this not met.'
}

const PLANS = {
  planned: "A task covers this. That doesn't show that the task did it.",
  outdated: 'Needs remapping. The task that covers this was planned for earlier wording.',
  uncovered: 'No task covers this.'
}

/** Why nobody can say anything about the results here. No result says that a requirement failed. */
const STATES = {
  other_workspace:
    "This objective belongs to another workspace, so its results don't cover this one.",
  workspace_gone: 'The workspace of this objective is gone, so nothing can be checked.',
  unavailable: "Heimdall couldn't be asked, so nobody can say what is verified."
}
const UNREAD = {
  failed: "Not known: the workspace couldn't be read.",
  timed_out: "Not known: the workspace couldn't be read in time."
}

const verdictText = (verdict, t) => t(VERDICTS[verdict])

export const clockText = (at, language) =>
  new Intl.DateTimeFormat(language, { timeStyle: 'short' }).format(at)

const dayText = (at, language) =>
  new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(at)

const wasJudged = ({ state, workspaceRead }) => state === 'read' && !(workspaceRead in UNREAD)

/** One word for a closed row, or null when nobody could judge anything, which is said once above. */
export function proofWord({ proof, verification }, t) {
  if (!proof || !wasJudged(verification)) {
    return null
  }
  return verdictText(proof.verified ? 'met' : (proof.contradicted ?? 'unverified'), t)
}

/** What is true of every row and would only fill the list, said once. */
export function verificationHint({ state, hasResults, workspaceRead }, t) {
  if (state !== 'read') {
    return t(STATES[state])
  }
  if (workspaceRead in UNREAD) {
    return t(
      workspaceRead === 'timed_out'
        ? "The workspace couldn't be read in time, so nobody can say what is verified now."
        : "The workspace couldn't be read, so nobody can say what is verified now."
    )
  }
  return hasResults
    ? null
    : t(
        'No independent review has run for this objective, so nothing here is verified. Links and changes are still shown.'
      )
}

/** What the comparison behind the list can't say, or null when it is whole. */
export function comparisonHints(compared, t) {
  const { status, complete, unlinked } = compared
  return [
    status === 'unavailable'
      ? t("These two versions couldn't be compared, so no change is shown here.")
      : !complete && t('Not everything was compared, so changes here may be missing.'),
    unlinked?.count > 0 &&
      t('Changes that no requirement is linked to: {count}', { count: unlinked.count })
  ].filter(Boolean)
}

/** Numbers that nobody can know are left out, and never shown as zero. */
export function requirementCountsText(
  { total, planned, verified, contradicted },
  verification,
  language,
  t
) {
  const { asOfMs } = verification
  return [
    ['Requirements', total],
    ['Planned', planned],
    ['Verified', verified],
    ['Not met or partly met', contradicted]
  ]
    .filter(([, count]) => count !== null)
    .map(([name, count]) => `${t(name)}: ${count}`)
    .concat(
      wasJudged(verification) ? t('Checked at {time}', { time: clockText(asOfMs, language) }) : []
    )
    .join(' · ')
}

export const plannedText = ({ proof: { planned }, verification: { state } }, t) =>
  t(PLANS[planned] ?? (state === 'unavailable' ? 'Not known.' : 'There is no plan yet.'))

/** Only a current independent pass says "Verified" here. A late review isn't quoted at all. */
export function verifiedText({ proof, verification }, language, t) {
  const { state, workspaceRead, asOfMs } = verification
  if (!wasJudged(verification)) {
    return t(STATES[state] ?? UNREAD[workspaceRead])
  }
  const time = clockText(asOfMs, language)
  const { verified, late, recorded, contradicted, why } = proof
  if (verified) {
    return t(
      'Verified when checked at {time}. An independent review of the current files passed.',
      {
        time
      }
    )
  }
  if (late) {
    return `${t('Not verified.')} ${t(REASONS.changed_during_review)}`
  }
  const lapsed = recorded !== null && recorded !== 'unverified' && contradicted === null
  return [
    t('Not verified when checked at {time}.', { time }),
    ...(lapsed
      ? [t('An independent review said “{verdict}”.', { verdict: verdictText(recorded, t) })]
      : []),
    // The next line says what a review found missing.
    ...(contradicted === null ? why.map((reason) => t(REASONS[reason] ?? REASONS.unknown)) : [])
  ].join(' ')
}

export function contradictedText({ proof: { contradicted }, verification }, t) {
  if (!wasJudged(verification)) {
    return t(UNREAD[verification.workspaceRead] ?? 'Not known.')
  }
  return t(CONTRADICTIONS[contradicted] ?? 'No review of the current files says so.')
}

const evidenceText = (evidenceId, t) => t('Evidence {id}', { id: evidenceId.slice(0, 8) })

export const reviewText = ({ evidenceId, tested }, language, t) =>
  [
    tested && dayText(tested.observedAtMs, language),
    tested?.environment,
    evidenceText(evidenceId, t)
  ]
    .filter(Boolean)
    .join(' · ')

export const otherReviewText = (
  { evidenceId, recorded, late, aboutCurrentText, observedAtMs },
  language,
  t
) =>
  [
    dayText(observedAtMs, language),
    t('It said “{verdict}”', { verdict: verdictText(recorded, t) }),
    evidenceText(evidenceId, t),
    ...(aboutCurrentText ? [] : [t('For earlier wording')]),
    ...(late ? [t('Files changed while it ran')] : [])
  ].join(' · ')

/** Something changed near the link, and the comparison can't say what became of the linked code. */
export const unresolvedText = ({ symbol }, t) =>
  t(
    symbol === null
      ? 'Something changed in this file outside its functions, so nobody can say whether it belongs to this.'
      : 'Something changed near here, but more than one function fits, so nobody can say which.'
  )
