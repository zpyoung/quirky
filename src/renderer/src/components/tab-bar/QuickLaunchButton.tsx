import React, { useCallback } from 'react'
import { toast } from 'sonner'
import { launchAgentInNewTab, type LaunchAgentInNewTabResult } from '@/lib/launch-agent-in-new-tab'
import { chatLaunchRefusalText, launchChatInNewTab } from '@/lib/launch-chat-in-new-tab'
import { newAgentLaunchRequestId } from '@/lib/agent-launch-request-id'
import { captureNativeChatComposerFocusIntent } from '@/components/native-chat/use-native-chat-composer-reveal-focus'
import { newAgentPromptOutcome } from '@/lib/new-agent-prompt-outcome'
import { activeAgentNotesSendFailureMessage } from '@/lib/active-agent-note-send-result'
import { Settings as SettingsIcon } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut
} from '@/components/ui/dropdown-menu'
import { getAgentCatalog, AgentIcon, ChatProviderIcon } from '@/lib/agent-catalog'
import { useAppStore } from '@/store'
import { useOptionalShortcutLabel } from '@/hooks/useShortcutLabel'
import type { TuiAgent } from '../../../../shared/tui-agent'
import type { AgentLaunchOverrides } from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import type { LaunchSource } from '../../../../shared/agent-kind'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { newBrainstormMenuRows, type NewTabAgentMenuRow } from '@/lib/new-tab-agent-menu-rows'
import { structuredAgentSessionTargetForHost } from '@/runtime/structured-agent-session-owner'
import { useStructuredAgentSessionHostCapability } from '@/runtime/structured-agent-session-host-capability'
import { AGENT_SESSION_BRAINSTORM_CAPABILITY } from '../../../../shared/agent-session-brainstorm/brainstorm-capability'
import { markBrainstormPending } from '../chat/brainstorm/brainstorm-pending-launches'
import { useNewTabAgentMenuRows, type NewTabAgentMenuModel } from './use-new-tab-agent-menu-rows'
import { useAgentDetectionTargetForWorktree } from '@/hooks/useAgentDetectionTarget'
import {
  chatRowHint,
  chatUnavailableLabel,
  rowId,
  rowLabel,
  rowTitle
} from './tab-agent-row-presentation'

export type QuickLaunchAgentMenuItemsProps = {
  worktreeId: string
  groupId: string
  /** Called after the tab is created so keyboard focus lands in the new xterm.
   *  Reuses the TabBar's existing double-rAF handoff — this component does
   *  not duplicate the focus logic. */
  onFocusTerminal: (tabId: string) => void
  /** Optional initial prompt forwarded to `launchAgentInNewTab`. When set,
   *  the picked agent boots with this prompt — argv/flag agents auto-submit,
   *  followup-path agents land it as a draft for the user to confirm. */
  prompt?: string
  /** Use non-default modes for generated context that must not become shell syntax. */
  promptDelivery?: 'auto-submit' | 'draft' | 'submit-after-ready'
  /** Telemetry surface for `agent_started.launch_source`. Defaults to
   *  `'tab_bar_quick_launch'` so the existing tab-bar `+` callsite is
   *  unchanged. */
  launchSource?: LaunchSource
  /** Called after a prompt is queued into the agent, or immediately for argv prompt launches. */
  onPromptDelivered?: () => void
  /** Given the launch's own delivery result while the prompt is still on its way. */
  onPromptHandedOff?: (delivered: Promise<unknown>) => void
  /** Nothing to send: e.g. every note is already on its way, so no agent is started. */
  disabled?: boolean
}

const PLACEHOLDER_WIDTHS = ['w-3/5', 'w-1/2', 'w-2/3', 'w-2/5', 'w-3/4', 'w-1/3', 'w-4/5', 'w-1/4']

function getCatalogEntry(agent: TuiAgent): { id: TuiAgent; label: string } | null {
  return getAgentCatalog().find((a) => a.id === agent) ?? null
}

export function useTabAgentMenuLaunch({
  worktreeId,
  groupId,
  onFocusTerminal,
  prompt,
  promptDelivery,
  launchSource,
  onPromptDelivered,
  onPromptHandedOff,
  disabled,
  onFocusHostTerminal,
  onFocusChat
}: QuickLaunchAgentMenuItemsProps & {
  onFocusHostTerminal?: () => void
  /** A New Chat opened at once: its composer takes the focus the menu gives back. */
  onFocusChat?: (tabId: string) => void
}) {
  const handleLaunched = useCallback(
    (result: LaunchAgentInNewTabResult, label: string, brainstorm = false) => {
      if (!result) {
        toast.error(
          translate(
            'auto.components.tab.bar.QuickLaunchButton.465e432ef1',
            'Could not build launch command for {{value0}}.',
            { value0: label }
          )
        )
        return
      }
      if (onPromptHandedOff && result.promptDeliveryResult) {
        const outcome = newAgentPromptOutcome({ delivery: result.promptDeliveryResult })
        onPromptHandedOff(outcome)
        // The notes keep the text, so they say once why it did not go, as a send to a chat does.
        void outcome.then(({ failure }) => {
          if (failure) {
            toast.error(
              translate('auto.store.slices.ui.53883b7bc3', "Couldn't send to {{value0}}", {
                value0: label
              }),
              {
                description: activeAgentNotesSendFailureMessage(failure.status, {
                  explicitTarget: true,
                  code: failure.code
                })
              }
            )
          }
        })
      }
      if (brainstorm) {
        // the chat takes its first send as the idea; a host-published chat is known only by session
        if (result.surface.kind === 'local-chat') {
          markBrainstormPending(result.surface.tabId)
        }
        void result.structuredSettlement?.then((settlement) => {
          if (settlement.kind === 'structured' || settlement.kind === 'visibility-unknown') {
            markBrainstormPending(settlement.sessionId)
          }
        })
      }
      if (result.surface.kind === 'local-chat') {
        onFocusChat?.(result.surface.tabId)
        return
      }
      if (result.surface.kind !== 'local-terminal') {
        onFocusHostTerminal?.()
        return
      }
      onFocusTerminal(result.surface.tabId)
    },
    [onFocusChat, onFocusHostTerminal, onFocusTerminal, onPromptHandedOff]
  )

  const runLaunch = useCallback(
    (row: NewTabAgentMenuRow, launchOverrides?: AgentLaunchOverrides) => {
      if (disabled || row.kind === 'chat-unavailable') {
        return
      }
      if (row.kind === 'chat') {
        void launchChatInNewTab({
          worktreeId,
          groupId,
          focusIntent: captureNativeChatComposerFocusIntent(),
          ...(row.executionHostId ? { selectedExecutionHostId: row.executionHostId } : {}),
          ...(row.engine !== null ? { engine: row.engine } : {}),
          ...(launchOverrides ? { launchOverrides } : {}),
          ...(prompt !== undefined ? { prompt } : {}),
          ...(promptDelivery !== undefined ? { promptDelivery } : {}),
          ...(launchSource !== undefined ? { launchSource } : {}),
          ...(onPromptDelivered !== undefined ? { onPromptDelivered } : {}),
          // Notes keep their text until it goes out, so the new chat's composer never gets a copy.
          ...(onPromptHandedOff ? { promptKeptByCaller: true as const } : {})
        }).then((outcome) => {
          if (outcome.kind === 'refused') {
            toast.error(chatLaunchRefusalText(outcome.reason))
            return
          }
          handleLaunched(outcome.launch, rowLabel(row), row.brainstorm === true)
        })
        return
      }
      const label = getCatalogEntry(row.agent)?.label ?? row.agent
      handleLaunched(
        launchAgentInNewTab({
          requestId: newAgentLaunchRequestId(),
          focusIntent: captureNativeChatComposerFocusIntent(),
          requestedSurface: 'terminal',
          selectedExecutionHostId: row.executionHostId,
          agent: row.agent,
          ...(launchOverrides ? { launchOverrides } : {}),
          worktreeId,
          groupId,
          ...(prompt !== undefined ? { prompt } : {}),
          ...(promptDelivery !== undefined ? { promptDelivery } : {}),
          ...(launchSource !== undefined ? { launchSource } : {}),
          ...(onPromptDelivered !== undefined ? { onPromptDelivered } : {}),
          ...(onPromptHandedOff ? { promptKeptByCaller: true as const } : {})
        }),
        label
      )
    },
    [
      worktreeId,
      groupId,
      prompt,
      promptDelivery,
      launchSource,
      onPromptDelivered,
      onPromptHandedOff,
      disabled,
      handleLaunched
    ]
  )

  return runLaunch
}

function QuickLaunchAgentMenuItemsInner(props: QuickLaunchAgentMenuItemsProps): React.JSX.Element {
  const detectionTarget = useAgentDetectionTargetForWorktree(props.worktreeId)
  const model = useNewTabAgentMenuRows(props.worktreeId, true, detectionTarget)
  const runLaunch = useTabAgentMenuLaunch(props)
  return (
    <ProjectedAgentMenuItems
      {...props}
      model={model}
      runLaunch={runLaunch}
      brainstorm={props.prompt === undefined}
    />
  )
}

/** The New brainstorm row, on the Chat row's engine, once the chat's host serves brainstorms. */
function NewBrainstormMenuItems({
  rows,
  disabled,
  runLaunch
}: {
  rows: readonly NewTabAgentMenuRow[]
  disabled: boolean
  runLaunch: (row: NewTabAgentMenuRow) => void
}): React.JSX.Element | null {
  const row = rows.find((each) => each.kind === 'chat')
  const target = structuredAgentSessionTargetForHost(row?.executionHostId)
  const served = useStructuredAgentSessionHostCapability(
    target ?? { kind: 'local' },
    AGENT_SESSION_BRAINSTORM_CAPABILITY
  )
  if (!served || target === null || !row || row.engine === null) {
    return null
  }
  const label = getAgentCatalog().find((entry) => entry.id === row.engine)?.label ?? row.engine
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        variant="launch"
        disabled={disabled}
        onSelect={() => runLaunch(row)}
        title={translate(
          'components.tab-bar.quickLaunch.newBrainstormTitle',
          'Turn an idea into a signed-off spec with {{agent}}',
          { agent: label }
        )}
      >
        <ChatProviderIcon engine={row.engine} size={14} />
        <span className="flex-1">
          {translate('components.tab-bar.quickLaunch.newBrainstorm', 'New brainstorm · {{agent}}', {
            agent: label
          })}
        </span>
      </DropdownMenuItem>
    </>
  )
}

export function ProjectedAgentMenuItems({
  disabled = false,
  model,
  runLaunch,
  brainstorm = true
}: {
  disabled?: boolean
  model: NewTabAgentMenuModel
  runLaunch: (row: NewTabAgentMenuRow) => void
  /** Offers the New brainstorm row; a menu that sends a prompt does not. */
  brainstorm?: boolean
}): React.JSX.Element {
  const defaultAgent = useAppStore((s) => s.settings?.defaultTuiAgent)
  const opensChatByDefault = useAppStore((s) => s.settings?.defaultAgentOpensChat === true)
  const openSettingsPage = useAppStore((s) => s.openSettingsPage)
  const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)
  const newAgentShortcut = useOptionalShortcutLabel('tab.newAgent')
  const openAgentSettings = useCallback(() => {
    openSettingsTarget({ pane: 'agents', repoId: null })
    openSettingsPage()
  }, [openSettingsPage, openSettingsTarget])
  if (model.state === 'loading') {
    // Why: rows fill in once when every answer is known, instead of reshuffling under the pointer.
    return (
      <>
        {PLACEHOLDER_WIDTHS.slice(0, model.placeholderCount).map((width) => (
          <DropdownMenuItem
            key={width}
            variant="launch"
            disabled
            aria-label={translate(
              'auto.components.tab.bar.QuickLaunchButton.agentsLoading',
              'Loading agents'
            )}
          >
            <span aria-hidden="true" className="flex h-[1lh] flex-1 items-center">
              <span className={cn('h-2 rounded-full bg-muted', width)} />
            </span>
          </DropdownMenuItem>
        ))}
        <AgentSettingsMenuItem onSelect={openAgentSettings} />
      </>
    )
  }
  const {
    rows,
    detection: { detectedIds, detectionFailed, needsServerUpdate }
  } = model
  return (
    <>
      {(detectedIds === null && (detectionFailed || needsServerUpdate)) || rows.length === 0 ? (
        <DropdownMenuItem
          disabled
          className="gap-2 rounded-[7px] px-2 py-1.5 text-[12px] leading-5 text-muted-foreground"
        >
          {needsServerUpdate
            ? translate(
                'auto.components.tab.bar.QuickLaunchButton.needsServerUpdate',
                'Update Quirky on this server to list this workspace’s agents'
              )
            : detectionFailed
              ? translate(
                  'auto.components.tab.bar.QuickLaunchButton.hostUnreachable',
                  'Can’t reach this workspace’s host to list its agents'
                )
              : detectedIds && detectedIds.length > 0
                ? translate(
                    'auto.components.tab.bar.QuickLaunchButton.8dea9b5cdf',
                    'No enabled agents'
                  )
                : translate(
                    'auto.components.tab.bar.QuickLaunchButton.e518f544b1',
                    'No agents detected'
                  )}
        </DropdownMenuItem>
      ) : null}
      {rows.map((row) => {
        if (row.kind === 'chat-unavailable') {
          return (
            <React.Fragment key={rowId(row)}>
              <DropdownMenuItem variant="launch" disabled>
                <ChatProviderIcon engine={null} size={14} />
                <span className="flex-1">{rowLabel(row)}</span>
                <span className="font-normal text-muted-foreground">
                  {chatUnavailableLabel(row.reason)}
                </span>
              </DropdownMenuItem>
              {rows.length > 1 ? <DropdownMenuSeparator /> : null}
            </React.Fragment>
          )
        }
        if (row.kind === 'chat') {
          const shortcut = opensChatByDefault && newAgentShortcut !== null ? newAgentShortcut : null
          return (
            <React.Fragment key={rowId(row)}>
              <DropdownMenuItem
                variant="launch"
                disabled={disabled}
                onSelect={() => runLaunch(row)}
                title={rowTitle(row)}
              >
                <ChatProviderIcon engine={row.engine} size={14} />
                <span className={cn('flex-1', opensChatByDefault && 'font-medium')}>
                  {rowLabel(row)}
                </span>
                <span className="font-normal text-muted-foreground">{chatRowHint(row)}</span>
                {shortcut ? <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut> : null}
              </DropdownMenuItem>
              {rows.length > 1 ? <DropdownMenuSeparator /> : null}
            </React.Fragment>
          )
        }
        const showsDefaultAgentShortcut =
          !opensChatByDefault &&
          newAgentShortcut !== null &&
          defaultAgent !== 'blank' &&
          row.agent === defaultAgent
        return (
          <DropdownMenuItem
            key={rowId(row)}
            variant="launch"
            disabled={disabled}
            onSelect={() => runLaunch(row)}
            title={rowTitle(row)}
          >
            <AgentIcon agent={row.agent} size={14} />
            <span className="flex-1">{rowLabel(row)}</span>
            {showsDefaultAgentShortcut ? (
              <DropdownMenuShortcut>{newAgentShortcut}</DropdownMenuShortcut>
            ) : null}
          </DropdownMenuItem>
        )
      })}
      {brainstorm ? (
        <NewBrainstormMenuItems
          rows={newBrainstormMenuRows(rows)}
          disabled={disabled}
          runLaunch={runLaunch}
        />
      ) : null}
      <AgentSettingsMenuItem onSelect={openAgentSettings} />
    </>
  )
}

function AgentSettingsMenuItem({ onSelect }: { onSelect: () => void }): React.JSX.Element {
  return (
    <DropdownMenuItem
      onSelect={onSelect}
      className="gap-2 rounded-[7px] px-2 py-1.5 text-[12px] leading-5 font-medium text-muted-foreground"
    >
      <SettingsIcon className="size-4" />
      {translate('auto.components.tab.bar.QuickLaunchButton.348a04c1ad', 'Agent settings…')}
    </DropdownMenuItem>
  )
}

export const QuickLaunchAgentMenuItems = React.memo(QuickLaunchAgentMenuItemsInner)
