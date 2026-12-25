import type { LucideIcon } from 'lucide-react'
import { CircleCheck, CircleX, GitMerge, GitPullRequest } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import type { InboxItemKind } from '../../../../shared/avatar/avatar-types'
import { PLUGIN_CONSENT_SOURCE_KIND } from '../../../../shared/avatar/avatar-hold-keys'
import {
  NEEDS_YOU_ORIGIN_LABELS,
  needsYouOriginNames
} from '../../../../shared/needs-you/needs-you-origin'
import type {
  NeedsYouAnswerer,
  NeedsYouItem,
  NeedsYouResolution,
  NeedsYouSurface
} from '../../../../shared/needs-you/needs-you-types'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'

const ORIGIN_SEGMENT_MAX = 28

/** The row's one-line title: the item's own title, else the first line of its words. */
export function needsYouItemTitle(item: NeedsYouItem): string {
  const title = item.title?.trim()
  if (title) {
    return title
  }
  return item.summary?.trim() || item.originalText.trim().split('\n')[0] || ''
}

/** Items the avatar must never settle and that open a detail view before any control. */
export function isFloorItem(item: Pick<NeedsYouItem, 'floor'>): boolean {
  return item.floor === 'irreversible' || item.floor === 'scope-change'
}

export function isRemoteEntry(entry: Pick<NeedsYouEntry, 'host'>): boolean {
  return entry.host.hostKey !== LOCAL_EXECUTION_HOST_ID
}

/** Shortens long text from the middle so both the start and the distinguishing end stay readable. */
export function truncateMiddle(text: string, max = ORIGIN_SEGMENT_MAX): string {
  if (text.length <= max) {
    return text
  }
  const keep = max - 1
  const head = Math.ceil(keep / 2)
  return `${text.slice(0, head)}…${text.slice(text.length - (keep - head))}`
}

export type NeedsYouOriginIcon =
  | 'workstream'
  | 'loop'
  | 'terminal'
  | 'chat'
  | 'pr'
  | 'watcher'
  | 'folder'

function originIconFor(item: NeedsYouItem): NeedsYouOriginIcon {
  switch (item.kind) {
    case 'workstream-decision':
    case 'workstream-escalation':
      return 'workstream'
    case 'loop-needs-you':
    case 'loop-paused':
    case 'loop-cap':
      return 'loop'
    case 'heimdall-approval':
    case 'heimdall-escalation':
      return 'watcher'
    case 'ci-failing':
    case 'pr-ready':
    case 'pr-merged':
      return 'pr'
    case 'chat-prompt':
      return 'chat'
    case 'approval':
    case 'ask':
    case 'reopened':
    case 'permission':
    case 'failed':
    case 'finished':
    case 'agent-finished':
      return item.origin?.workspaceKind === 'folder-workspace' ? 'folder' : 'terminal'
  }
}

export type NeedsYouOriginPath = {
  icon: NeedsYouOriginIcon
  /** Where it happened: workstream, loop, worktree or folder. */
  place: string
  /** Who raised it: the agent, liaison or watcher. */
  agent: string | null
  project: string | null
  /** The host's name, only for an item on another machine. */
  host: string | null
  full: string
}

/** The row's origin path, `place › agent · project`, with the host named when it isn't this computer. */
export function needsYouOriginPath(entry: NeedsYouEntry): NeedsYouOriginPath {
  const { item } = entry
  const { place, agent, project } = needsYouOriginNames(
    item,
    translate(`components.needsYou.origin.${item.kind}`, NEEDS_YOU_ORIGIN_LABELS[item.kind])
  )
  const host = isRemoteEntry(entry) ? entry.host.label : null
  const full = [host, place, agent, project].filter(Boolean).join(' · ')
  return { icon: originIconFor(item), place, agent, project, host, full }
}

export type NeedsYouGlyph = { Icon: LucideIcon; className: string; label: string }

/** The glyph an update leads with; each pairs a shape with a state color so color is never alone. */
export function needsYouUpdateGlyph(kind: InboxItemKind): NeedsYouGlyph {
  switch (kind) {
    case 'ci-failing':
    case 'failed':
      return {
        Icon: CircleX,
        className: 'text-agent-failed',
        label: translate('components.needsYou.glyph.failed', 'Failed')
      }
    case 'pr-merged':
      return {
        Icon: GitMerge,
        className: 'text-primary',
        label: translate('components.needsYou.glyph.merged', 'Merged')
      }
    case 'pr-ready':
      return {
        Icon: GitPullRequest,
        className: 'text-primary',
        label: translate('components.needsYou.glyph.ready', 'Checks passed')
      }
    case 'workstream-decision':
    case 'workstream-escalation':
    case 'heimdall-approval':
    case 'heimdall-escalation':
    case 'loop-needs-you':
    case 'loop-paused':
    case 'loop-cap':
    case 'ask':
    case 'finished':
    case 'reopened':
    case 'permission':
    case 'chat-prompt':
    case 'approval':
    case 'agent-finished':
      return {
        Icon: CircleCheck,
        className: 'text-agent-done',
        label: translate('components.needsYou.glyph.finished', 'Finished')
      }
  }
}

/** What the row menu's cancel item says for this kind, or null when it can only be answered or opened. */
export function cancelLabelFor(kind: InboxItemKind): string | null {
  switch (kind) {
    case 'ask':
    case 'approval':
    case 'workstream-escalation':
      return translate('components.needsYou.cancel.question', 'Cancel the question')
    case 'loop-needs-you':
    case 'loop-paused':
    case 'loop-cap':
      return translate('components.needsYou.cancel.loop', 'Stop loop')
    case 'permission':
      return translate('components.needsYou.cancel.agent', 'Stop agent')
    case 'chat-prompt':
      return translate('components.needsYou.cancel.chat', 'Stop chat')
    case 'workstream-decision':
    case 'heimdall-approval':
    case 'heimdall-escalation':
    case 'reopened':
    case 'failed':
    case 'finished':
    case 'agent-finished':
    case 'ci-failing':
    case 'pr-ready':
    case 'pr-merged':
      return null
  }
}

/** The label of the "Go to" link: where the item's source lives. */
export function goToLabelFor(item: NeedsYouItem): string {
  if (item.source.kind === PLUGIN_CONSENT_SOURCE_KIND) {
    return translate('components.needsYou.goTo.pluginReview', 'Review plugin update')
  }
  switch (item.kind) {
    case 'workstream-decision':
    case 'workstream-escalation':
      return translate('components.needsYou.goTo.workstream', 'Go to workstream')
    case 'loop-needs-you':
    case 'loop-paused':
    case 'loop-cap':
      return translate('components.needsYou.goTo.loop', 'Go to loop')
    case 'heimdall-approval':
    case 'heimdall-escalation':
      return translate('components.needsYou.goTo.watcher', 'Go to watcher')
    case 'ci-failing':
    case 'pr-ready':
    case 'pr-merged':
      return translate('components.needsYou.goTo.pr', 'Go to PR')
    case 'chat-prompt':
      return translate('components.needsYou.goTo.chat', 'Open chat')
    case 'permission':
      return translate('components.needsYou.goTo.terminal', 'Go to terminal')
    case 'ask':
    case 'approval':
    case 'reopened':
    case 'failed':
    case 'finished':
    case 'agent-finished':
      return translate('components.needsYou.goTo.default', 'Go to source')
  }
}

function surfaceLabel(surface: NeedsYouSurface | undefined): string {
  switch (surface) {
    case 'phone':
      return translate('components.needsYou.surface.phone', 'phone')
    case 'terminal':
      return translate('components.needsYou.surface.terminal', 'terminal')
    case 'chat':
      return translate('components.needsYou.surface.chat', 'chat')
    case 'desktop':
    case undefined:
      return translate('components.needsYou.surface.desktop', 'desktop')
  }
}

/** Who ended an item, as the chip prints it: `You · phone`, `Avatar`, `Avatar · rule`. */
export function answererChipText(resolution: NeedsYouResolution | null | undefined): string | null {
  const by: NeedsYouAnswerer | undefined = resolution?.by
  switch (by) {
    case 'you':
      return translate('components.needsYou.answerer.you', 'You · {{surface}}', {
        surface: surfaceLabel(resolution?.surface)
      })
    case 'avatar':
      return translate('components.needsYou.answerer.avatar', 'Avatar')
    case 'rule':
      return translate('components.needsYou.answerer.rule', 'Avatar · rule')
    case 'source':
    case undefined:
      return null
  }
}

export type RecentOutcome = { headline: string; detail: string | null; chip: string | null }

/** What a Recent row prints for how the item ended: the answer, a note on why, and who gave it. */
export function recentOutcomeOf(item: NeedsYouItem): RecentOutcome {
  const resolution = item.resolution ?? null
  const chip = answererChipText(resolution)
  switch (resolution?.reason) {
    case 'answered':
      return {
        headline:
          resolution.answerLabel ?? translate('components.needsYou.recent.answered', 'Answered'),
        // `unconfirmed` stays silent: a plugin that never confirms ends there after a normal read
        detail:
          item.answerDelivery === 'pending'
            ? translate('components.needsYou.recent.awaitingPickup', 'waiting to be picked up')
            : null,
        chip
      }
    case 'cleared':
      return {
        headline: translate('components.needsYou.recent.cleared', 'Cleared'),
        detail: null,
        chip
      }
    case 'opened':
      return {
        headline: translate('components.needsYou.recent.cleared', 'Cleared'),
        detail: translate('components.needsYou.recent.opened', 'when you opened it'),
        chip
      }
    case 'checks-green':
      return {
        headline: translate('components.needsYou.recent.cleared', 'Cleared'),
        detail: translate('components.needsYou.recent.checksGreen', 'checks passed'),
        chip
      }
    case 'withdrawn':
      return {
        headline:
          resolution.by === 'you'
            ? translate('components.needsYou.recent.cancelled', 'Cancelled')
            : translate('components.needsYou.recent.withdrawn', 'No longer needs attention'),
        detail: null,
        chip
      }
    case 'timed-out':
      return {
        headline: translate('components.needsYou.recent.withdrawn', 'No longer needs attention'),
        detail: translate('components.needsYou.recent.timedOut', 'it timed out'),
        chip
      }
    case 'source-gone':
      return {
        headline: translate('components.needsYou.recent.withdrawn', 'No longer needs attention'),
        detail: translate('components.needsYou.recent.sourceGone', 'its source is gone'),
        chip
      }
    case undefined:
      return {
        headline:
          resolution?.answerLabel ?? translate('components.needsYou.recent.resolved', 'Resolved'),
        detail: null,
        chip
      }
  }
}
