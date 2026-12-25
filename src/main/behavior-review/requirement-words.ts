import { ENGLISH_BEHAVIOR_WORDS } from '../../shared/behavior-review/behavior-review-text'
import type { RequirementWords } from '../../shared/behavior-review/requirement-text'

/** With its zone, since a phone can be in another one than this host. */
const hostTime = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short'
})

/** What a client that draws only the summary reads. */
export const ENGLISH_REQUIREMENT_WORDS: RequirementWords = {
  kinds: ENGLISH_BEHAVIOR_WORDS.kinds,
  time: (at) => hostTime.format(at),
  reading: 'Requirement results are still being read.',
  objectiveNeeded: 'This workspace has several objectives. Open System Explorer to choose one.',
  notIndexed:
    'The versions of this comparison aren’t indexed any more, so its requirement results can’t be read.',
  failed: 'Requirement results couldn’t be read.',
  unjudged: {
    timed_out:
      'The workspace couldn’t be read in time, so nobody can say which requirements are verified now.',
    unread:
      'The workspace couldn’t be read, so nobody can say which requirements are verified now.',
    unavailable: 'Heimdall gave no results for this workspace, so nobody can say what is verified.'
  },
  checked: (time) =>
    `Approved requirements, checked at ${time} against the workspace as it is now, not these two versions:`,
  nothingOpen: (time) =>
    `Checked at ${time}: no linked code changed here, and every approved requirement is verified.`,
  noLinkedChangeAt: (time) => `Checked at ${time}: no linked code changed here.`,
  noLinkedChange: 'No linked code changed here.',
  scenario: (id, title) => `${id} “${title}”`,
  linkedChange: (changes) => `Linked code changed here (${changes}).`,
  change: (kind, symbol) => `${kind} in ${symbol}`,
  more: 'and more',
  unclearChange:
    'Something changed near its linked code, and nobody can say whether it belongs to it.',
  verdicts: {
    met: 'Verified by a review of the current files.',
    partial: 'A review of the current files found it partly met.',
    missing: 'A review of the current files found it not met.',
    unverified: 'Not verified.'
  },
  said: {
    met: 'An independent review said “Verified”.',
    partial: 'An independent review said “Partly met”.',
    missing: 'An independent review said “Not met”.'
  },
  reasons: {
    changed_during_review:
      'Files changed while the review ran, so its answer covers no version of them.',
    no_review: 'No independent review has looked at it yet.',
    files_changed: 'The files that the review looked at changed.',
    text_changed: 'The approved text changed after the review.',
    corrected_since: 'A correction was applied after the review.',
    check_changed: 'What the review had to check changed.',
    review_setup_changed: 'The instructions or gates of the review changed.',
    other_machine: 'The review ran on another kind of machine.',
    reviewer_unsure: 'The reviewer looked at the current files and couldn’t tell.',
    withdrawn: 'The result was withdrawn.',
    unknown: 'The verifier gave a reason that isn’t known here.'
  },
  notApproved: 'It isn’t among the approved requirements that were read.',
  changedOmitted: (count) =>
    `Linked code of more requirements changed here than listed. Left out: ${count}.`,
  noReview: 'No independent review has run for this objective, so nothing is verified.',
  others: (contradicted, unverified) =>
    `Other requirements: ${contradicted} not met or partly met, ${unverified} not verified.`,
  othersVerified: 'Every other approved requirement is verified.',
  all: (contradicted, unverified) =>
    `Approved requirements: ${contradicted} not met or partly met, ${unverified} not verified.`,
  allVerified: 'Every approved requirement is verified.',
  comparedInPart: 'Not everything was compared, so changes here may be missing.',
  approvalInPart: 'Not every approved requirement was read, so some may be missing.',
  unlinkedChanges: (count) =>
    count === 1
      ? '1 change here isn’t linked to any requirement.'
      : `${count} changes here aren’t linked to any requirement.`,
  runs: {
    used: {
      before: (run, environment) =>
        `Recorded run ${run} (${environment}) says it used the old version.`,
      after: (run, environment) =>
        `Recorded run ${run} (${environment}) says it used the new version.`
    },
    completed: (symbol, count) =>
      `In it, ${symbol} completed ${count} times for one operation; the spans don’t show whether each one had the effect.`,
    expectsOnce: (scenario) => `${scenario} expects once. This is one occurrence, not a verdict.`,
    omitted: (count) => `More findings in recorded runs: ${count}.`,
    notCompared: (count, commit) =>
      count === 1
        ? `1 recorded run couldn’t be compared: ${commit === undefined ? 'its version' : `commit ${commit}`} isn’t indexed.`
        : `${count} recorded runs couldn’t be compared: ${commit === undefined ? 'their versions aren’t' : `commit ${commit} isn’t`} indexed.`
  }
}
