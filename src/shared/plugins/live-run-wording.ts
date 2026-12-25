import { resourceViewState } from '../../packages/plugin-sdk/live-resources'
import { formatCurrencyAmount } from '../currency-format'
import type { RecentRun, RunDeliveryView } from './live-run-view'
import type { PairedResourceState } from './paired-resource-follower'

type Translate = (key: string, fallback: string, options?: Record<string, unknown>) => string

/** The same shape as a decision card's evidence rows, so one component can draw both. */
export type LiveRunRow = {
  label: string
  lines: { text: string; strong?: true }[]
  tone?: 'neutral' | 'good' | 'warn' | 'bad'
}
type Tone = NonNullable<LiveRunRow['tone']>

const DELIVERY: Record<RunDeliveryView['delivery'], (t: Translate) => string> = {
  running: (t) => t('components.pluginTab.liveRun.delivery.running', 'In progress'),
  stopped: (t) =>
    t('components.pluginTab.liveRun.delivery.stopped', 'Stopped before it was delivered'),
  verified: (t) =>
    t(
      'components.pluginTab.liveRun.delivery.verified',
      'Completed, and every required check passed'
    ),
  unverified: (t) =>
    t(
      'components.pluginTab.liveRun.delivery.unverified',
      'Completed, but not every required check passed on the final work'
    ),
  unknown: (t) =>
    t('components.pluginTab.liveRun.delivery.unknown', 'Can’t tell yet whether this was delivered')
}
const DELIVERY_TONES: Record<RunDeliveryView['delivery'], Tone> = {
  running: 'neutral',
  stopped: 'warn',
  verified: 'good',
  unverified: 'warn',
  unknown: 'neutral'
}

const RUN_STATUS: Record<RecentRun['status'], (t: Translate) => string> = {
  running: DELIVERY.running,
  completed: (t) => t('components.pluginTab.liveRun.status.completed', 'Completed'),
  stopped: (t) => t('components.pluginTab.liveRun.status.stopped', 'Stopped'),
  unknown: (t) => t('components.pluginTab.liveRun.status.unknown', 'State unknown')
}

const PENDING: Record<string, (t: Translate) => string> = {
  'stage-approval': (t) =>
    t('components.pluginTab.liveRun.pending.stageApproval', 'Approve this stage’s work'),
  'handoff-approval': (t) =>
    t('components.pluginTab.liveRun.pending.handoffApproval', 'Approve the hand-off'),
  'round-cap': (t) =>
    t('components.pluginTab.liveRun.pending.roundCap', 'All review rounds are used'),
  'attempts-exhausted': (t) =>
    t('components.pluginTab.liveRun.pending.attemptsExhausted', 'All attempts are used'),
  'check-errors': (t) =>
    t('components.pluginTab.liveRun.pending.checkErrors', 'A check couldn’t run'),
  'relaunches-exhausted': (t) =>
    t('components.pluginTab.liveRun.pending.relaunchesExhausted', 'The agent keeps stopping'),
  'stage-skip': (t) =>
    t('components.pluginTab.liveRun.pending.stageSkip', 'Decide whether to skip this stage'),
  'cast-fallback': (t) =>
    t('components.pluginTab.liveRun.pending.castFallback', 'Choose a replacement agent')
}
/** Newer Pipelines versions can wait for more reasons than this app has words for. */
export function pendingReason(kind: string, t: Translate): string {
  return Object.hasOwn(PENDING, kind)
    ? PENDING[kind](t)
    : t('components.pluginTab.liveRun.pending.other', 'Waiting for a decision')
}

const stagesDone = ({ done, total }: { done: number; total: number }, t: Translate) =>
  t('components.pluginTab.liveRun.stagesDone', '{{done}} of {{total}} stages done', { done, total })

/** One bounded line, which also stands in for the details when a host can't send them. */
export function describeRecentRun(run: RecentRun, t: Translate): string {
  return [
    RUN_STATUS[run.status](t),
    run.status === 'running' ? run.stageName : null,
    run.pendingDecision ? pendingReason(run.pendingDecision, t) : null,
    run.progress ? stagesDone(run.progress, t) : null
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Why a part has gaps. Null when nothing is known to be missing. */
function gap(state: RunDeliveryView['sources']['run'], t: Translate): string | null {
  switch (state) {
    case 'stale':
      return t('components.pluginTab.liveRun.gap.stale', 'May be out of date')
    case 'withheld':
      return t('components.pluginTab.liveRun.gap.withheld', 'Not shared with this device')
    case 'missing':
      return t('components.pluginTab.liveRun.gap.missing', 'Not recorded')
    case 'unavailable':
      return t('components.pluginTab.liveRun.gap.unavailable', 'Couldn’t be read')
    case 'current':
    case undefined:
      return null
  }
}

function costText({ cost }: RunDeliveryView, t: Translate): string | null {
  if (!cost) {
    return null
  }
  if (!cost.currency || !cost.micros) {
    return t('components.pluginTab.liveRun.cost.unavailable', 'No single total is available')
  }
  const amount = formatCurrencyAmount(Number(cost.micros) / 1_000_000, cost.currency)
  switch (cost.quality) {
    case 'reported':
      return amount
    case 'estimated':
      return t('components.pluginTab.liveRun.cost.estimated', '{{amount}}, estimated', { amount })
    default:
      return t('components.pluginTab.liveRun.cost.partial', '{{amount}}, some costs are missing', {
        amount
      })
  }
}

/** Every part gets a row, and says so when it is unknown. */
export function describeRunDelivery(run: RunDeliveryView, t: Translate): LiveRunRow[] {
  const { stage, sources, verification } = run
  const unknown = t('components.pluginTab.liveRun.unknown', 'Unknown')
  const row = (label: string, texts: (string | null | undefined)[], tone?: Tone): LiveRunRow => {
    const lines = texts.flatMap((text) => (text ? [{ text }] : []))
    return { label, lines: lines.length > 0 ? lines : [{ text: unknown }], ...(tone && { tone }) }
  }
  const runGap = gap(sources.run, t)
  const checksGap = gap(sources.verification, t)
  const isFailed = verification?.state === 'failed'
  return [
    row(
      t('components.pluginTab.liveRun.row.delivery', 'Delivery'),
      [DELIVERY[run.delivery](t)],
      DELIVERY_TONES[run.delivery]
    ),
    ...(run.pendingDecision
      ? [
          row(
            t('components.pluginTab.liveRun.row.pending', 'Waiting for you'),
            [pendingReason(run.pendingDecision, t)],
            'warn'
          )
        ]
      : []),
    ...(stage
      ? [
          row(t('components.pluginTab.liveRun.row.stage', 'Stage'), [
            stage.name,
            stage.attempt
              ? t('components.pluginTab.liveRun.attempt', 'Attempt {{attempt}}', {
                  attempt: stage.attempt
                })
              : null
          ])
        ]
      : []),
    row(t('components.pluginTab.liveRun.row.progress', 'Progress'), [
      run.progress && stagesDone(run.progress, t),
      runGap
    ]),
    row(
      t('components.pluginTab.liveRun.row.checks', 'Required checks'),
      [
        verification &&
          (verification.required > 0
            ? t(
                'components.pluginTab.liveRun.checksPassed',
                '{{verified}} of {{required}} passed',
                {
                  verified: verification.verified,
                  required: verification.required
                }
              )
            : t('components.pluginTab.liveRun.noChecks', 'None required')),
        checksGap
      ],
      isFailed ? 'bad' : undefined
    ),
    row(t('components.pluginTab.liveRun.row.verified', 'Last verified commit'), [
      run.verifiedCommit ??
        (checksGap || !verification
          ? null
          : t('components.pluginTab.liveRun.noneVerified', 'None yet'))
    ]),
    row(t('components.pluginTab.liveRun.row.cost', 'Cost'), [
      costText(run, t),
      gap(sources.cost, t)
    ])
  ]
}

/** What changed enough to say out loud. The other rows move too often to be read each time. */
export function runHeadline(run: RunDeliveryView, t: Translate): string {
  return [
    DELIVERY[run.delivery](t),
    run.stage?.name,
    run.pendingDecision && pendingReason(run.pendingDecision, t)
  ]
    .filter(Boolean)
    .join('. ')
}

export type FollowingDescription = {
  notice: string | null
  /** Whether the held view may still be shown. */
  canShow: boolean
}

/** What to say about the connection itself. */
export function describeFollowing(
  state: PairedResourceState | null,
  now: number,
  t: Translate
): FollowingDescription {
  switch (state?.status) {
    case undefined:
      return { notice: loadingNotice(t), canShow: false }
    case 'connecting':
    case 'live': {
      const freshness = state.view && resourceViewState(state.view, now + state.clockOffset)
      if (!freshness || freshness === 'expired') {
        return { notice: loadingNotice(t), canShow: false }
      }
      if (state.status === 'connecting') {
        return { notice: reconnectingNotice(t), canShow: true }
      }
      return { notice: freshness === 'stale' ? staleNotice(t) : null, canShow: true }
    }
    case 'unavailable':
    case 'closed':
      return { notice: unfollowedNotice(state.reason, t), canShow: false }
  }
}

const loadingNotice = (t: Translate) =>
  t('components.pluginTab.liveRun.state.loading', 'Waiting for the computer…')
const reconnectingNotice = (t: Translate) =>
  t('components.pluginTab.liveRun.state.reconnecting', 'Reconnecting. This may be out of date.')
const staleNotice = (t: Translate) =>
  t('components.pluginTab.liveRun.state.stale', 'This may be out of date.')

type Unfollowed = Extract<PairedResourceState, { status: 'unavailable' | 'closed' }>

/** The host never says whether access, the plugin or the project went away, so this doesn't guess. */
function unfollowedNotice(reason: Unfollowed['reason'], t: Translate): string {
  switch (reason) {
    case 'unsupported_host':
      return t(
        'components.pluginTab.liveRun.state.unsupportedHost',
        'Update Quirky on the computer to follow its runs here.'
      )
    case 'unsupported_client':
      return t(
        'components.pluginTab.liveRun.state.unsupportedClient',
        'Update Quirky on this device to follow runs here.'
      )
    case 'unsupported_version':
    case 'no_paired_version':
      return t(
        'components.pluginTab.liveRun.state.unsupportedVersion',
        'The Pipelines version on the computer can’t share this with your device.'
      )
    case 'missing':
      return t('components.pluginTab.liveRun.state.missing', 'This isn’t on the computer any more.')
    case 'revoked':
    case 'not_enabled':
    case 'not_provided':
      return t(
        'components.pluginTab.liveRun.state.notShared',
        'The computer isn’t sharing this project’s runs with your device. Turn on Pipelines and Run History there, and allow this device to use Run History.'
      )
    default:
      return t(
        'components.pluginTab.liveRun.state.unavailable',
        'Can’t read this from the computer right now.'
      )
  }
}

/** Which state of the run is on screen, and when the host last confirmed it. */
export function describeRevision(
  run: Pick<RunDeliveryView, 'revision'>,
  readAt: string,
  t: Translate
): string {
  return run.revision === null
    ? t('components.pluginTab.liveRun.readAt', 'Read at {{time}}', { time: readAt })
    : t('components.pluginTab.liveRun.revision', 'Update {{revision}}, read at {{time}}', {
        revision: run.revision,
        time: readAt
      })
}
