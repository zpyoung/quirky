import { translate } from '@/i18n/i18n'
import type {
  BehaviorPlace,
  BehaviorReviewUnavailable
} from '../../../../shared/behavior-review/behavior-review'
import type { BehaviorWords } from '../../../../shared/behavior-review/behavior-review-text'

/** The host's words for a change in the reader's own language. */
export function behaviorWords(): BehaviorWords {
  return {
    kinds: {
      retry_limit_changed: translate(
        'components.behaviorReview.kind.retryLimitChanged',
        'Retry limit changed'
      ),
      retry_condition_changed: translate(
        'components.behaviorReview.kind.retryConditionChanged',
        'Retries under another condition'
      ),
      retry_delay_changed: translate(
        'components.behaviorReview.kind.retryDelayChanged',
        'Retry delay changed'
      ),
      retry_added: translate('components.behaviorReview.kind.retryAdded', 'Retries added'),
      retry_removed: translate('components.behaviorReview.kind.retryRemoved', 'Retries removed'),
      catch_removed: translate(
        'components.behaviorReview.kind.catchRemoved',
        'Errors no longer caught'
      ),
      guard_inverted: translate(
        'components.behaviorReview.kind.guardInverted',
        'Condition reversed'
      ),
      limit_changed: translate('components.behaviorReview.kind.limitChanged', 'Limit changed'),
      guard_removed: translate('components.behaviorReview.kind.guardRemoved', 'Condition removed'),
      guard_added: translate('components.behaviorReview.kind.guardAdded', 'Condition added'),
      guard_changed: translate('components.behaviorReview.kind.guardChanged', 'Condition changed'),
      wait_changed: translate('components.behaviorReview.kind.waitChanged', 'Waiting changed'),
      write_added: translate('components.behaviorReview.kind.writeAdded', 'Write added'),
      write_removed: translate('components.behaviorReview.kind.writeRemoved', 'Write removed'),
      target_changed: translate(
        'components.behaviorReview.kind.targetChanged',
        'Calls something else'
      ),
      order_changed: translate('components.behaviorReview.kind.orderChanged', 'Order changed'),
      exit_added: translate('components.behaviorReview.kind.exitAdded', 'Early exit added'),
      exit_removed: translate('components.behaviorReview.kind.exitRemoved', 'Early exit removed'),
      exit_changed: translate('components.behaviorReview.kind.exitChanged', 'Result changed'),
      catch_added: translate('components.behaviorReview.kind.catchAdded', 'Errors now caught'),
      call_added: translate('components.behaviorReview.kind.callAdded', 'Call added'),
      call_removed: translate('components.behaviorReview.kind.callRemoved', 'Call removed'),
      function_removed: translate(
        'components.behaviorReview.kind.functionRemoved',
        'Function removed'
      ),
      function_added: translate('components.behaviorReview.kind.functionAdded', 'Function added'),
      match_ambiguous: translate(
        'components.behaviorReview.kind.matchAmbiguous',
        'Function split or merged'
      ),
      step_moved: translate('components.behaviorReview.kind.stepMoved', 'Step moved'),
      function_moved: translate('components.behaviorReview.kind.functionMoved', 'Function moved'),
      code_changed: translate(
        'components.behaviorReview.kind.codeChanged',
        'Code changed in a way the analyzer can’t explain'
      )
    },
    risks: {
      sustained_polling: translate(
        'components.behaviorReview.risk.sustainedPolling',
        'It could keep repeating for as long as its condition holds'
      ),
      later_failures_reach_callers: translate(
        'components.behaviorReview.risk.laterFailuresReachCallers',
        'Failures could now reach its callers'
      ),
      calls_can_overlap: translate(
        'components.behaviorReview.risk.callsCanOverlap',
        'Calls could now overlap'
      ),
      later_steps_can_start_first: translate(
        'components.behaviorReview.risk.laterStepsCanStartFirst',
        'Later steps could start before this one ends'
      ),
      write_newly_reachable: translate(
        'components.behaviorReview.risk.writeNewlyReachable',
        'A write could now happen where it didn’t before'
      ),
      call_can_be_skipped: translate(
        'components.behaviorReview.risk.callCanBeSkipped',
        'A call could now be skipped'
      )
    },
    unknowns: {
      dynamic_call: translate(
        'components.behaviorReview.unknown.dynamicCall',
        'What a call reaches is decided while it runs'
      ),
      ambiguous_call: translate(
        'components.behaviorReview.unknown.ambiguousCall',
        'A call could reach more than one place'
      ),
      unresolved_call: translate(
        'components.behaviorReview.unknown.unresolvedCall',
        'A call couldn’t be followed'
      ),
      callback_may_not_run: translate(
        'components.behaviorReview.unknown.callbackMayNotRun',
        'A callback may never run'
      ),
      unmodeled_code: translate(
        'components.behaviorReview.unknown.unmodeledCode',
        'Some of this code wasn’t analyzed'
      ),
      limit_source_unproven: translate(
        'components.behaviorReview.unknown.limitSourceUnproven',
        'Where the limit comes from isn’t clear'
      ),
      delay_source_unproven: translate(
        'components.behaviorReview.unknown.delaySourceUnproven',
        'Where the delay comes from isn’t clear'
      ),
      matched_by_similarity: translate(
        'components.behaviorReview.unknown.matchedBySimilarity',
        'The two versions were matched because they look alike'
      ),
      callers_not_found: translate(
        'components.behaviorReview.unknown.callersNotFound',
        'Nothing that calls this was found'
      ),
      callers_not_followed: translate(
        'components.behaviorReview.unknown.callersNotFollowed',
        'Not every caller was followed'
      )
    },
    handling: {
      awaited: translate('components.behaviorReview.handling.awaited', 'Waits for the result'),
      joined: translate('components.behaviorReview.handling.joined', 'Waits together with others'),
      returned: translate('components.behaviorReview.handling.returned', 'Returns the promise'),
      detached: translate(
        'components.behaviorReview.handling.detached',
        'Doesn’t wait for the result'
      )
    },
    limit: (value) =>
      translate('components.behaviorReview.side.limit', 'Limit {{value}}', { value }),
    noLimit: translate('components.behaviorReview.side.noLimit', 'No limit found'),
    delay: (kind, ms) =>
      ms === null
        ? translate('components.behaviorReview.side.delayComputed', 'Computed delay')
        : kind === 'capped'
          ? translate('components.behaviorReview.side.delayUpTo', 'Delay up to {{ms}} ms', { ms })
          : kind === 'fixed'
            ? translate('components.behaviorReview.side.delay', 'Delay {{ms}} ms', { ms })
            : translate(
                'components.behaviorReview.side.delayComputedMs',
                'Computed delay, {{ms}} ms',
                { ms }
              ),
    runsWhen: (conditions) =>
      translate('components.behaviorReview.side.runsWhen', 'Runs when {{conditions}}', {
        conditions
      }),
    always: translate('components.behaviorReview.side.always', 'Runs every time'),
    order: (names) =>
      translate('components.behaviorReview.side.order', 'Order: {{names}}', { names }),
    absent: translate('components.behaviorReview.side.absent', 'Not there')
  }
}

export function behaviorPlaceWords({ path, symbol }: BehaviorPlace): string {
  return symbol === null
    ? path
    : translate('components.behaviorReview.list.place', '{{symbol}} in {{path}}', { symbol, path })
}

/** Why there is nothing to show, or null when the analyzer isn't there to miss. */
export function behaviorUnavailableWords(reason: BehaviorReviewUnavailable): string | null {
  switch (reason) {
    case 'not-enabled':
      return null
    case 'not-granted':
      return translate(
        'components.behaviorReview.unavailable.notGranted',
        'Code Intelligence can’t read this project. Give it access in Settings to see behavioral changes.'
      )
    case 'analyzer-outdated':
      return translate(
        'components.behaviorReview.unavailable.analyzerOutdated',
        'Update Code Intelligence to see behavioral changes.'
      )
    case 'versions-gone':
      return translate(
        'components.behaviorReview.unavailable.versionsGone',
        'Behavioral changes can’t be shown because there are no snapshots to compare.'
      )
    case 'no-versions':
      return translate(
        'components.behaviorReview.unavailable.noVersions',
        'Behavioral changes can’t be shown because this folder wasn’t captured both before and after.'
      )
    case 'not-pinned':
      return translate(
        'components.behaviorReview.unavailable.notPinned',
        'Behavioral changes can’t be shown because this diff isn’t between two known commits.'
      )
    case 'not-fetched':
      return translate(
        'components.behaviorReview.unavailable.notFetched',
        'These commits aren’t in this repository yet. Fetch them to see behavioral changes.'
      )
    case 'no-common-base':
      return translate(
        'components.behaviorReview.unavailable.noCommonBase',
        'Behavioral changes can’t be shown because the two versions share no history.'
      )
    case 'remote':
      return translate(
        'components.behaviorReview.unavailable.remote',
        'Behavioral changes can’t be shown for files on another computer.'
      )
    case 'too-large':
      return translate(
        'components.behaviorReview.unavailable.tooLarge',
        'This workspace is too large to compare behavior.'
      )
    case 'failed':
      return translate('components.behaviorReview.unavailable.failed', 'Couldn’t compare behavior.')
  }
}
