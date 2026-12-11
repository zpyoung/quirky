import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Send, Sparkles } from 'lucide-react'
import { useAppStore } from '@/store'
import type { AgentSendPopoverTargetMode } from '@/store/slices/ui'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { ReviewNotesSendMenuContent } from './ReviewNotesSendMenuContent'
import type { DiffCommentDeliverySnapshot } from '../../../../shared/diff-comment-changes'
import { namedHostForOwnerRef } from '@/lib/resolve-owner'
import {
  deliveredDiffCommentState,
  recordDeliveredDiffComments,
  diffCommentSendKey,
  holdNotesForSend,
  isNoteInFlight,
  useNotesInFlightVersion
} from '@/lib/notes-send-in-flight'
import { translate } from '@/i18n/i18n'

const ENABLED_SEND_TOOLTIP = 'Send notes to an agent'

export type NotesSendMenuScope<TNote> = {
  id: string
  label: string
  notes: readonly TNote[]
  /** The prompt for the notes this send carries: notes another send holds are left out. */
  formatPrompt: (notes: readonly TNote[]) => string
}

type SendableNotesScope<TNote> = Omit<NotesSendMenuScope<TNote>, 'formatPrompt'> & {
  prompt: string
}

export type NotesSendMenuProps<TNote> = {
  worktreeId: string
  groupId: string
  modeIdParts: readonly string[]
  scopes: readonly NotesSendMenuScope<TNote>[]
  defaultScopeId?: string
  source?: AgentSendPopoverTargetMode['source']
  targetModeLabel?: string
  triggerClassName?: string
  triggerLabel?: string
  triggerCount?: number
  actionLabel?: string
  disabledTooltip?: string
  iconClassName?: string
  align?: 'start' | 'center' | 'end'
  // A new nonce value asks this menu to open (e.g. from a keyboard shortcut).
  // Only a single mounted instance should be driven this way.
  openRequestNonce?: number | null
  // Wall-clock deadline after which a never-consumed request is dropped instead
  // of opening the menu. Checked here, on the commit that acts on the request,
  // so it reads exact time rather than a render clock that can lag or freeze.
  openRequestExpiresAt?: number | null
  onOpenRequestHandled?: () => void
}

export function buildNotesSendTargetModeId(modeIdParts: readonly string[]): string {
  // Why: length-prefixing preserves part boundaries even when paths or ids
  // contain the separator, keeping unrelated note send targets distinct.
  return `note-send:${modeIdParts.map((part) => `${part.length}:${part}`).join('|')}`
}

export function NotesSendMenu<TNote extends DiffCommentDeliverySnapshot>({
  worktreeId,
  groupId,
  modeIdParts,
  scopes,
  defaultScopeId,
  source = 'diff-notes',
  targetModeLabel,
  triggerClassName,
  triggerLabel,
  triggerCount,
  actionLabel,
  disabledTooltip = 'All notes sent',
  iconClassName = 'size-3.5',
  align = 'end',
  openRequestNonce = null,
  openRequestExpiresAt = null,
  onOpenRequestHandled
}: NotesSendMenuProps<TNote>): React.JSX.Element {
  const openAgentSendPopoverTargetMode = useAppStore((s) => s.openAgentSendPopoverTargetMode)
  const closeAgentSendPopoverTargetMode = useAppStore((s) => s.closeAgentSendPopoverTargetMode)
  const activeTargetModeId = useAppStore((s) => s.agentSendPopoverTargetMode?.id ?? null)
  const clearDeliveredDiffComments = useAppStore((s) => s.clearDeliveredDiffComments)
  const hostId =
    useAppStore((s) => namedHostForOwnerRef(s, { workspaceId: worktreeId })) ?? undefined
  const deliveryScope = JSON.stringify([hostId ?? null, worktreeId])
  const [sendMenuOpen, setSendMenuOpen] = useState(false)
  const targetModeId = useMemo(() => buildNotesSendTargetModeId(modeIdParts), [modeIdParts])
  const inFlightVersion = useNotesInFlightVersion()
  const { sendableScopes, failedCleanup } = useMemo(() => {
    void inFlightVersion
    const failed = new Map<string, TNote>()
    const sendableScopes: SendableNotesScope<TNote>[] = scopes.map(({ formatPrompt, ...scope }) => {
      const notes = scope.notes.filter((note) => {
        const key = diffCommentSendKey(note, deliveryScope)
        const delivered = deliveredDiffCommentState(key)
        if (delivered === 'failed') {
          failed.set(key, note)
        }
        return delivered === undefined && !isNoteInFlight(key)
      })
      return { ...scope, notes, prompt: notes.length > 0 ? formatPrompt(notes) : '' }
    })
    return { sendableScopes, failedCleanup: [...failed.values()] }
  }, [inFlightVersion, scopes, deliveryScope])
  const enabledScopes = useMemo(
    () => sendableScopes.filter((scope) => scope.notes.length > 0),
    [sendableScopes]
  )
  const defaultScope = useMemo(() => {
    const requested = enabledScopes.find((scope) => scope.id === defaultScopeId)
    return requested ?? enabledScopes[0] ?? null
  }, [defaultScopeId, enabledScopes])
  const hasDeliverableNotes = enabledScopes.length > 0
  const canRetryCleanup = failedCleanup.length > 0
  const clearNotes = useCallback(
    (notes: readonly TNote[]) => clearDeliveredDiffComments(worktreeId, notes, hostId),
    [clearDeliveredDiffComments, hostId, worktreeId]
  )
  // Notes only on their way to an agent are not sent yet.
  const disabledReason = scopes.some((scope) => scope.notes.length > 0)
    ? translate('components.native-chat.question.sending', 'Sending…')
    : disabledTooltip

  const markDelivered = useCallback(
    (notes: readonly TNote[]) => {
      recordDeliveredDiffComments(deliveryScope, notes, clearNotes)
    },
    [clearNotes, deliveryScope]
  )
  const holdInFlight = useCallback(
    (notes: readonly TNote[]) => (delivered: Promise<unknown>) =>
      holdNotesForSend(
        notes.map((note) => diffCommentSendKey(note, deliveryScope)),
        delivered,
        () => markDelivered(notes)
      ),
    [deliveryScope, markDelivered]
  )

  const openTargetMode = useCallback(
    (scope: SendableNotesScope<TNote>) => {
      if (scope.notes.length === 0) {
        return
      }
      openAgentSendPopoverTargetMode({
        id: targetModeId,
        worktreeId,
        source,
        prompt: scope.prompt,
        label: targetModeLabel ?? scope.label,
        launchSource: 'notes_send',
        onPromptDelivered: () => markDelivered(scope.notes),
        onPromptHandedOff: holdInFlight(scope.notes)
      })
    },
    [
      holdInFlight,
      markDelivered,
      openAgentSendPopoverTargetMode,
      source,
      targetModeId,
      targetModeLabel,
      worktreeId
    ]
  )

  const handleOpenChange = useCallback(
    (open: boolean) => {
      setSendMenuOpen(open)
      if (open) {
        if (defaultScope) {
          openTargetMode(defaultScope)
        }
      } else {
        closeAgentSendPopoverTargetMode(targetModeId)
      }
    },
    [closeAgentSendPopoverTargetMode, defaultScope, openTargetMode, targetModeId]
  )

  const effectiveSendMenuOpen =
    sendMenuOpen && (activeTargetModeId === targetModeId || canRetryCleanup)
  if (sendMenuOpen && activeTargetModeId !== targetModeId && !canRetryCleanup) {
    // Why: avoid rendering a stale menu for one paint after another send target
    // wins; the local open bit is only meaningful while this target is active.
    setSendMenuOpen(false)
  }

  useEffect(
    () => () => {
      closeAgentSendPopoverTargetMode(targetModeId)
    },
    [closeAgentSendPopoverTargetMode, targetModeId]
  )

  useEffect(() => {
    if (openRequestNonce == null) {
      return
    }
    // Why: only open when notes remain and the request has not aged out; either
    // way clear it so a stale nonce cannot reopen the menu on a later remount.
    const expired = openRequestExpiresAt != null && Date.now() >= openRequestExpiresAt
    if (!expired && hasDeliverableNotes && defaultScope) {
      handleOpenChange(true)
    }
    onOpenRequestHandled?.()
  }, [
    openRequestNonce,
    openRequestExpiresAt,
    hasDeliverableNotes,
    defaultScope,
    handleOpenChange,
    onOpenRequestHandled
  ])

  return (
    <DropdownMenu modal={false} open={effectiveSendMenuOpen} onOpenChange={handleOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={cn(
                'inline-flex items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground',
                triggerClassName
              )}
              disabled={!hasDeliverableNotes && !canRetryCleanup}
              aria-label={
                triggerLabel
                  ? translate(
                      'auto.components.editor.NotesSendMenu.433928cd9f',
                      'Send {{value0}} to an agent',
                      { value0: triggerLabel }
                    )
                  : ENABLED_SEND_TOOLTIP
              }
              // A disabled button can't take focus, so its tooltip never reaches screen readers.
              aria-description={hasDeliverableNotes || canRetryCleanup ? undefined : disabledReason}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
            >
              {triggerLabel ? (
                <>
                  <Sparkles className="size-3 text-violet-500 dark:text-violet-400" />
                  <span className="whitespace-nowrap">{triggerLabel}</span>
                  {triggerCount !== undefined ? (
                    <span className="rounded-full bg-background/80 px-1 text-[10px] tabular-nums text-muted-foreground">
                      {triggerCount}
                    </span>
                  ) : null}
                  <span className="mx-0.5 h-3 w-px bg-border/70" aria-hidden />
                </>
              ) : null}
              <Send className={iconClassName} />
              {actionLabel ? <span className="whitespace-nowrap">{actionLabel}</span> : null}
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        {hasDeliverableNotes || disabledReason ? (
          <TooltipContent side="bottom" sideOffset={6}>
            {canRetryCleanup && !hasDeliverableNotes
              ? translate('reviewNotes.retryCleanup', 'Retry clearing sent notes')
              : hasDeliverableNotes
                ? ENABLED_SEND_TOOLTIP
                : disabledReason}
          </TooltipContent>
        ) : null}
      </Tooltip>
      <DropdownMenuContent
        align={align}
        className="min-w-[220px]"
        onInteractOutside={preventAgentSendTargetOutsideDismiss}
        onPointerDownOutside={preventAgentSendTargetOutsideDismiss}
      >
        {canRetryCleanup ? (
          <DropdownMenuItem
            onSelect={() =>
              recordDeliveredDiffComments(deliveryScope, failedCleanup, clearNotes, true)
            }
          >
            {translate('reviewNotes.retryCleanup', 'Retry clearing sent notes')}
          </DropdownMenuItem>
        ) : null}
        {scopes.length > 1 ? (
          <>
            <DropdownMenuLabel>
              {translate('auto.components.editor.NotesSendMenu.44dc5e60a6', 'Send notes')}
            </DropdownMenuLabel>
            {sendableScopes.map((scope) => (
              <DropdownMenuSub key={scope.id}>
                <DropdownMenuSubTrigger
                  disabled={scope.notes.length === 0}
                  className="[&>svg:last-child]:ml-0"
                  onPointerEnter={() => openTargetMode(scope)}
                  onFocus={() => openTargetMode(scope)}
                >
                  <NoteScopeMenuRow label={scope.label} count={scope.notes.length} />
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="min-w-[180px]">
                  <ReviewNotesSendMenuContent
                    worktreeId={worktreeId}
                    groupId={groupId}
                    prompt={scope.prompt}
                    promptDelivery="submit-after-ready"
                    launchSource="notes_send"
                    onPromptDelivered={() => markDelivered(scope.notes)}
                    onPromptHandedOff={holdInFlight(scope.notes)}
                    onLaunchDone={() => handleOpenChange(false)}
                  />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ))}
          </>
        ) : defaultScope ? (
          <ReviewNotesSendMenuContent
            worktreeId={worktreeId}
            groupId={groupId}
            prompt={defaultScope?.prompt ?? ''}
            promptDelivery="submit-after-ready"
            launchSource="notes_send"
            onPromptDelivered={() => {
              if (defaultScope) {
                markDelivered(defaultScope.notes)
              }
            }}
            onPromptHandedOff={holdInFlight(defaultScope?.notes ?? [])}
            onLaunchDone={() => handleOpenChange(false)}
          />
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function preventAgentSendTargetOutsideDismiss(event: CustomEvent<{ originalEvent: Event }>) {
  const target = event.detail.originalEvent.target
  if (!(target instanceof Element)) {
    return
  }
  if (
    target.closest(
      '[data-agent-send-target="eligible"], [data-agent-send-target="disabled"], [data-agent-send-target="sending"]'
    )
  ) {
    event.preventDefault()
  }
}

function NoteScopeMenuRow({ label, count }: { label: string; count: number }): React.JSX.Element {
  return (
    <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
      <span className="truncate">{label}</span>
      <span className="text-[11px] tabular-nums text-muted-foreground">{count}</span>
    </span>
  )
}
