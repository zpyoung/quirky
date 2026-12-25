import { getIntlLocale, translate } from '@/i18n/i18n'
import type { RequirementWords } from '../../../../shared/behavior-review/requirement-text'
import { behaviorWords } from './behavior-review-words'

function clockWords(at: number): string {
  return new Intl.DateTimeFormat(getIntlLocale(), { timeStyle: 'short' }).format(at)
}

/** The host's sentences about requirements in the reader's own language and time zone. */
export function requirementWords(): RequirementWords {
  return {
    kinds: behaviorWords().kinds,
    time: clockWords,
    reading: translate(
      'components.behaviorReview.requirements.reading',
      'Requirement results are still being read.'
    ),
    objectiveNeeded: translate(
      'components.behaviorReview.requirements.objectiveNeeded',
      'This workspace has several objectives. Open System Explorer to choose one.'
    ),
    notIndexed: translate(
      'components.behaviorReview.requirements.notIndexed',
      'The versions of this comparison aren’t indexed any more, so its requirement results can’t be read.'
    ),
    failed: translate(
      'components.behaviorReview.requirements.failed',
      'Requirement results couldn’t be read.'
    ),
    unjudged: {
      timed_out: translate(
        'components.behaviorReview.requirements.timedOut',
        'The workspace couldn’t be read in time, so nobody can say which requirements are verified now.'
      ),
      unread: translate(
        'components.behaviorReview.requirements.unread',
        'The workspace couldn’t be read, so nobody can say which requirements are verified now.'
      ),
      unavailable: translate(
        'components.behaviorReview.requirements.unavailable',
        'Heimdall gave no results for this workspace, so nobody can say what is verified.'
      )
    },
    checked: (time) =>
      translate(
        'components.behaviorReview.requirements.checked',
        'Approved requirements, checked at {{time}} against the workspace as it is now, not these two versions:',
        { time }
      ),
    nothingOpen: (time) =>
      translate(
        'components.behaviorReview.requirements.nothingOpen',
        'Checked at {{time}}: no linked code changed here, and every approved requirement is verified.',
        { time }
      ),
    noLinkedChangeAt: (time) =>
      translate(
        'components.behaviorReview.requirements.noLinkedChangeAt',
        'Checked at {{time}}: no linked code changed here.',
        { time }
      ),
    noLinkedChange: translate(
      'components.behaviorReview.requirements.noLinkedChange',
      'No linked code changed here.'
    ),
    scenario: (id, title) =>
      translate('components.behaviorReview.requirements.scenario', '{{id}} “{{title}}”', {
        id,
        title
      }),
    linkedChange: (changes) =>
      translate(
        'components.behaviorReview.requirements.linkedChange',
        'Linked code changed here ({{changes}}).',
        { changes }
      ),
    change: (kind, symbol) =>
      translate('components.behaviorReview.requirements.change', '{{kind}} in {{symbol}}', {
        kind,
        symbol
      }),
    more: translate('components.behaviorReview.requirements.more', 'and more'),
    unclearChange: translate(
      'components.behaviorReview.requirements.unclearChange',
      'Something changed near its linked code, and nobody can say whether it belongs to it.'
    ),
    verdicts: {
      met: translate(
        'components.behaviorReview.requirements.met',
        'Verified by a review of the current files.'
      ),
      partial: translate(
        'components.behaviorReview.requirements.partial',
        'A review of the current files found it partly met.'
      ),
      missing: translate(
        'components.behaviorReview.requirements.missing',
        'A review of the current files found it not met.'
      ),
      unverified: translate('components.behaviorReview.requirements.unverified', 'Not verified.')
    },
    said: {
      met: translate(
        'components.behaviorReview.requirements.saidMet',
        'An independent review said “Verified”.'
      ),
      partial: translate(
        'components.behaviorReview.requirements.saidPartial',
        'An independent review said “Partly met”.'
      ),
      missing: translate(
        'components.behaviorReview.requirements.saidMissing',
        'An independent review said “Not met”.'
      )
    },
    reasons: {
      changed_during_review: translate(
        'components.behaviorReview.requirements.changedDuringReview',
        'Files changed while the review ran, so its answer covers no version of them.'
      ),
      no_review: translate(
        'components.behaviorReview.requirements.noReviewYet',
        'No independent review has looked at it yet.'
      ),
      files_changed: translate(
        'components.behaviorReview.requirements.filesChanged',
        'The files that the review looked at changed.'
      ),
      text_changed: translate(
        'components.behaviorReview.requirements.textChanged',
        'The approved text changed after the review.'
      ),
      corrected_since: translate(
        'components.behaviorReview.requirements.correctedSince',
        'A correction was applied after the review.'
      ),
      check_changed: translate(
        'components.behaviorReview.requirements.checkChanged',
        'What the review had to check changed.'
      ),
      review_setup_changed: translate(
        'components.behaviorReview.requirements.reviewSetupChanged',
        'The instructions or gates of the review changed.'
      ),
      other_machine: translate(
        'components.behaviorReview.requirements.otherMachine',
        'The review ran on another kind of machine.'
      ),
      reviewer_unsure: translate(
        'components.behaviorReview.requirements.reviewerUnsure',
        'The reviewer looked at the current files and couldn’t tell.'
      ),
      withdrawn: translate(
        'components.behaviorReview.requirements.withdrawn',
        'The result was withdrawn.'
      ),
      unknown: translate(
        'components.behaviorReview.requirements.unknownReason',
        'The verifier gave a reason that isn’t known here.'
      )
    },
    notApproved: translate(
      'components.behaviorReview.requirements.notApproved',
      'It isn’t among the approved requirements that were read.'
    ),
    changedOmitted: (count) =>
      translate(
        'components.behaviorReview.requirements.changedOmitted',
        'Linked code of more requirements changed here than listed. Left out: {{count}}.',
        { count }
      ),
    noReview: translate(
      'components.behaviorReview.requirements.noReview',
      'No independent review has run for this objective, so nothing is verified.'
    ),
    others: (contradicted, unverified) =>
      translate(
        'components.behaviorReview.requirements.others',
        'Other requirements: {{contradicted}} not met or partly met, {{unverified}} not verified.',
        { contradicted, unverified }
      ),
    othersVerified: translate(
      'components.behaviorReview.requirements.othersVerified',
      'Every other approved requirement is verified.'
    ),
    all: (contradicted, unverified) =>
      translate(
        'components.behaviorReview.requirements.all',
        'Approved requirements: {{contradicted}} not met or partly met, {{unverified}} not verified.',
        { contradicted, unverified }
      ),
    allVerified: translate(
      'components.behaviorReview.requirements.allVerified',
      'Every approved requirement is verified.'
    ),
    comparedInPart: translate(
      'components.behaviorReview.requirements.comparedInPart',
      'Not everything was compared, so changes here may be missing.'
    ),
    approvalInPart: translate(
      'components.behaviorReview.requirements.approvalInPart',
      'Not every approved requirement was read, so some may be missing.'
    ),
    unlinkedChanges: (count) =>
      count === 1
        ? translate(
            'components.behaviorReview.requirements.unlinkedOne',
            '{{count}} change here isn’t linked to any requirement.',
            { count }
          )
        : translate(
            'components.behaviorReview.requirements.unlinkedMany',
            '{{count}} changes here aren’t linked to any requirement.',
            { count }
          ),
    runs: observedRunWords()
  }
}

function observedRunWords(): RequirementWords['runs'] {
  return {
    used: {
      before: (run, environment) =>
        translate(
          'components.behaviorReview.requirements.runUsedBefore',
          'Recorded run {{run}} ({{environment}}) says it used the old version.',
          { run, environment }
        ),
      after: (run, environment) =>
        translate(
          'components.behaviorReview.requirements.runUsedAfter',
          'Recorded run {{run}} ({{environment}}) says it used the new version.',
          { run, environment }
        )
    },
    completed: (symbol, count) =>
      translate(
        'components.behaviorReview.requirements.runCompleted',
        'In it, {{symbol}} completed {{count}} times for one operation; the spans don’t show whether each one had the effect.',
        { symbol, count }
      ),
    expectsOnce: (scenario) =>
      translate(
        'components.behaviorReview.requirements.runExpectsOnce',
        '{{scenario}} expects once. This is one occurrence, not a verdict.',
        { scenario }
      ),
    omitted: (count) =>
      translate(
        'components.behaviorReview.requirements.runsOmitted',
        'More findings in recorded runs: {{count}}.',
        { count }
      ),
    notCompared: (count, commit) => {
      if (commit === undefined) {
        return count === 1
          ? translate(
              'components.behaviorReview.requirements.runNotCompared',
              '{{count}} recorded run couldn’t be compared: its version isn’t indexed.',
              { count }
            )
          : translate(
              'components.behaviorReview.requirements.runsNotCompared',
              '{{count}} recorded runs couldn’t be compared: their versions aren’t indexed.',
              { count }
            )
      }
      return count === 1
        ? translate(
            'components.behaviorReview.requirements.runCommitMissing',
            '{{count}} recorded run couldn’t be compared: commit {{commit}} isn’t indexed.',
            { count, commit }
          )
        : translate(
            'components.behaviorReview.requirements.runsCommitMissing',
            '{{count}} recorded runs couldn’t be compared: commit {{commit}} isn’t indexed.',
            { count, commit }
          )
    }
  }
}
