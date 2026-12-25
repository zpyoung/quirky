import { useState } from 'react'
import { TERMINAL_APPROVAL_SOURCE_KIND } from '../../../../shared/needs-you/needs-you-types'
import {
  isPluginApprovalSource,
  PLUGIN_CONSENT_SOURCE_KIND
} from '../../../../shared/avatar/avatar-hold-keys'
import {
  Bot,
  Check,
  ExternalLink,
  Folder,
  GitPullRequest,
  MessageSquare,
  MoreHorizontal,
  Repeat,
  ShieldCheck,
  Terminal,
  Workflow
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'
import { NeedsYouExpandedControls, NeedsYouStripControls } from './NeedsYouAnswerControls'
import { cancelAskOnHost, cancelNeedsYouItem } from './needs-you-client'
import { goToNeedsYouSource } from './needs-you-navigation'
import type { RowOutcome } from './needs-you-outcome'
import {
  cancelLabelFor,
  goToLabelFor,
  needsYouItemTitle,
  needsYouOriginPath,
  truncateMiddle,
  type NeedsYouOriginIcon
} from './needs-you-presentation'
import { formatWaitTime } from './needs-you-time'

function OriginIcon({ icon }: { icon: NeedsYouOriginIcon }): React.JSX.Element {
  const className = 'size-3 shrink-0'
  switch (icon) {
    case 'workstream':
      return <Workflow aria-hidden="true" className={className} />
    case 'loop':
      return <Repeat aria-hidden="true" className={className} />
    case 'terminal':
      return <Terminal aria-hidden="true" className={className} />
    case 'chat':
      return <MessageSquare aria-hidden="true" className={className} />
    case 'pr':
      return <GitPullRequest aria-hidden="true" className={className} />
    case 'watcher':
      return <ShieldCheck aria-hidden="true" className={className} />
    case 'folder':
      return <Folder aria-hidden="true" className={className} />
  }
}

function OriginLine({ entry }: { entry: NeedsYouEntry }): React.JSX.Element {
  const path = needsYouOriginPath(entry)
  return (
    <div
      data-needs-you-origin=""
      title={path.full}
      className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-xs whitespace-nowrap text-muted-foreground"
    >
      {path.host !== null ? (
        <Badge variant="hostContext">{truncateMiddle(path.host, 16)}</Badge>
      ) : null}
      <span className="inline-flex min-w-0 items-center gap-1">
        <OriginIcon icon={path.icon} />
        <span className="truncate">{truncateMiddle(path.place)}</span>
      </span>
      {path.agent !== null ? (
        <>
          <span aria-hidden="true" className="opacity-50">
            ›
          </span>
          <span className="truncate">{truncateMiddle(path.agent, 20)}</span>
        </>
      ) : null}
      {path.project !== null ? (
        <>
          <span aria-hidden="true" className="opacity-50">
            ·
          </span>
          <span className="truncate">{truncateMiddle(path.project, 20)}</span>
        </>
      ) : null}
    </div>
  )
}

function goToOrExplain(entry: NeedsYouEntry): void {
  if (!goToNeedsYouSource(entry)) {
    toast.error(
      translate(
        'components.needsYou.goToFailed',
        "Couldn't open where this came from in this window."
      )
    )
  }
}

function RowMenu({
  entry,
  onError
}: {
  entry: NeedsYouEntry
  onError: (message: string) => void
}): React.JSX.Element {
  const cancelLabel =
    isPluginApprovalSource(entry.item.source.kind) ||
    entry.item.source.kind === PLUGIN_CONSENT_SOURCE_KIND
      ? null
      : cancelLabelFor(entry.item.kind)
  const destructive =
    entry.item.kind === 'permission' ||
    entry.item.kind === 'chat-prompt' ||
    entry.item.kind === 'loop-needs-you' ||
    entry.item.kind === 'loop-paused' ||
    entry.item.kind === 'loop-cap'
  const cancel = (): void => {
    const request =
      entry.legacyAsk === null
        ? cancelNeedsYouItem(entry.host, entry.item.id)
        : cancelAskOnHost(entry.host, entry.legacyAsk.askId)
    request.catch((caught: unknown) =>
      onError(
        readIpcErrorDetail(caught) ??
          translate('components.needsYou.cancelFailed', "Couldn't cancel it at its source.")
      )
    )
  }
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={translate('components.needsYou.moreActions', 'More actions')}
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="left">
          {translate('components.needsYou.moreActions', 'More actions')}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => goToOrExplain(entry)}>
          {goToLabelFor(entry.item)}
        </DropdownMenuItem>
        {cancelLabel === null ? null : (
          <DropdownMenuItem variant={destructive ? 'destructive' : 'default'} onSelect={cancel}>
            {cancelLabel}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The code line a permission prompt leads with, so what would run is visible before you decide. */
function CommandLine({ command }: { command: string }): React.JSX.Element {
  return (
    <code
      data-needs-you-command=""
      title={command}
      className="block truncate rounded-sm border border-border bg-code-background px-1.5 py-0.5 font-mono text-xs"
    >
      {command}
    </code>
  )
}

function ExpandedContext({ entry }: { entry: NeedsYouEntry }): React.JSX.Element | null {
  const { item } = entry
  if (!item.command && !item.context) {
    return null
  }
  return (
    <div className="flex flex-col gap-2 border-l-2 border-border py-1 pl-2.5 text-xs text-muted-foreground">
      {item.command ? (
        <pre
          data-needs-you-command=""
          className="rounded-sm border border-border bg-code-background px-2 py-1.5 font-mono text-xs whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]"
        >
          {item.command}
        </pre>
      ) : null}
      {item.context ? (
        <p
          className={cn(
            'whitespace-pre-wrap [overflow-wrap:anywhere]',
            item.review && 'font-mono text-foreground'
          )}
        >
          {item.context}
        </p>
      ) : null}
    </div>
  )
}

/**
 * One item waiting on you, as a strip with its wait time, origin path and answer controls, or
 * expanded in place with its context and a Go to link. A held row belongs to the avatar: shown,
 * not counted, and still answerable.
 */
export function NeedsYouRow({
  entry,
  now,
  held = false,
  outcome,
  expanded,
  onToggleExpanded,
  onOutcome,
  onReview
}: {
  entry: NeedsYouEntry
  now: number
  held?: boolean
  outcome: RowOutcome | null
  expanded: boolean
  onToggleExpanded: () => void
  onOutcome: (outcome: RowOutcome) => void
  onReview: () => void
}): React.JSX.Element {
  const { item } = entry
  const [menuError, setMenuError] = useState<string | null>(null)
  const title = needsYouItemTitle(item)
  const settled = outcome !== null
  const terminalOnly =
    item.source.kind === TERMINAL_APPROVAL_SOURCE_KIND && item.answerShape === 'none'
  return (
    <div
      role="listitem"
      data-needs-you-row=""
      data-item-kind={item.kind}
      data-held={held ? 'true' : undefined}
      data-expanded={expanded ? 'true' : undefined}
      className={cn(
        'group/row grid grid-cols-[44px_1fr] gap-x-2.5 border-t border-border py-2.25 pr-3 pl-2 first:border-t-0 hover:bg-accent/55',
        expanded && 'bg-background'
      )}
    >
      <div className="flex flex-col items-end pt-px">
        <span
          className={cn(
            'font-mono text-xs leading-tight',
            held ? 'font-medium text-muted-foreground' : 'font-semibold text-agent-question-text',
            settled && 'opacity-35'
          )}
        >
          {formatWaitTime(now - item.waitStartAt)}
        </span>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        {held ? (
          <span
            data-needs-you-held-tag=""
            className="inline-flex w-fit items-center gap-1 rounded-full bg-muted px-1.5 text-2xs font-medium text-foreground"
          >
            <Bot aria-hidden="true" className="size-3" />
            {translate('components.needsYou.held.tag', 'Avatar is on it')}
          </span>
        ) : null}
        <div className="flex min-w-0 items-center gap-1">
          <OriginLine entry={entry} />
          {settled ? null : (
            <div data-needs-you-row-actions="" className="-my-1 flex shrink-0 items-center gap-0.5">
              {expanded ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => goToOrExplain(entry)}
                >
                  {goToLabelFor(item)}
                  <ExternalLink aria-hidden="true" />
                </Button>
              ) : null}
              <RowMenu entry={entry} onError={setMenuError} />
            </div>
          )}
        </div>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggleExpanded}
          className={cn(
            'min-w-0 rounded-sm text-left text-sm [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            held ? 'font-medium text-muted-foreground' : 'font-medium text-foreground'
          )}
        >
          {title}
        </button>
        {!expanded && item.command ? <CommandLine command={item.command} /> : null}
        {!expanded &&
        item.source.kind === TERMINAL_APPROVAL_SOURCE_KIND &&
        item.permissionWarning ? (
          <p className="text-xs whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
            {item.permissionWarning}
          </p>
        ) : null}
        {expanded ? <ExpandedContext entry={entry} /> : null}
        {terminalOnly && item.commandClipped ? (
          <p className="text-xs text-muted-foreground">
            {translate(
              'components.needsYou.commandClipped',
              "Claude's screen can't show the whole command, so answer it in the terminal."
            )}
          </p>
        ) : null}
        {settled ? (
          <div
            role="status"
            data-needs-you-outcome={outcome.kind}
            className="flex items-center gap-1.5 text-xs text-muted-foreground"
          >
            <Check aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
            <span className="[overflow-wrap:anywhere]">{outcome.message}</span>
          </div>
        ) : expanded ? (
          <NeedsYouExpandedControls
            entry={entry}
            onOutcome={onOutcome}
            onCollapse={onToggleExpanded}
          />
        ) : (
          <NeedsYouStripControls
            entry={entry}
            onOutcome={onOutcome}
            onExpand={onToggleExpanded}
            onReview={onReview}
          />
        )}
        {held && !settled ? (
          <p className="text-xs text-muted-foreground">
            {translate('components.needsYou.held.hint', 'Answering here takes it from the avatar.')}
          </p>
        ) : null}
        {menuError !== null ? (
          <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
            {menuError}
          </p>
        ) : null}
      </div>
    </div>
  )
}
