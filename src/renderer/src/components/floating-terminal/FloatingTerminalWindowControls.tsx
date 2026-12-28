import { useCallback } from 'react'
import { Bot, Maximize2, MessageSquare, Minimize2, Minus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { getAgentCatalog, AgentIcon } from '@/lib/agent-catalog'
import { PluginAgentIcon } from '@/lib/plugin-agent-icon'
import { PI_BOLT_AGENT_ID, piBoltIsDefault } from '../../../../shared/plugins/pi-bolt-agent-id'
import { focusTerminalTabSurface } from '@/lib/focus-terminal-tab-surface'
import { launchAgentInNewTab } from '@/lib/launch-agent-in-new-tab'
import { launchChatInNewTab, type LaunchChatInNewTabArgs } from '@/lib/launch-chat-in-new-tab'
import { reportChatLaunchRefusal } from '../chat-plugin/chat-unavailable-dialog-store'
import { newAgentLaunchRequestId } from '@/lib/agent-launch-request-id'
import { useAppStore } from '@/store'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import {
  DEFAULT_DISABLED_TUI_AGENTS,
  isTuiAgentEnabled
} from '../../../../shared/tui-agent-selection'
import { translate } from '@/i18n/i18n'
import { useOptionalShortcutLabel } from '@/hooks/useShortcutLabel'
import AgentLaunchPicker from '@/components/agent/AgentLaunchPicker'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import type { AgentLaunchOverrides } from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import type { TuiAgent } from '../../../../shared/tui-agent'
import type { StructuredAgentId } from '../../../../shared/agent-session-provider-handle'

type FloatingTerminalWindowControlsProps = {
  maximized: boolean
  onToggleMaximized: () => void
  onMinimize: () => void
}

const controlButtonClassName =
  'border-border bg-secondary text-secondary-foreground shadow-xs hover:bg-accent hover:text-accent-foreground'

// Why: matches the repo convention (e.g. ReviewPRViewAnimatedVisual) of
// surfacing the live keybinding in a tooltip as "Label (shortcut)", while
// degrading to a bare label when the action is unbound (default on Win/Linux,
// and for minimize on every platform).
function withShortcutHint(label: string, shortcutLabel: string | null): string {
  return shortcutLabel ? `${label} (${shortcutLabel})` : label
}

export function FloatingTerminalWindowControls({
  maximized,
  onToggleMaximized,
  onMinimize
}: FloatingTerminalWindowControlsProps): React.JSX.Element {
  const defaultTuiAgent = useAppStore((s) => s.settings?.defaultTuiAgent ?? null)
  const opensChat = useAppStore((s) => s.settings?.defaultAgentOpensChat === true)
  const piBoltDefault = useAppStore((s) => piBoltIsDefault(s.settings))
  const chatActionLabel = piBoltDefault
    ? translate(
        'auto.components.floating.terminal.FloatingTerminalWindowControls.648352c51f',
        'Open {{value0}} in floating workspace',
        { value0: 'Pi-Bolt' }
      )
    : translate(
        'auto.components.floating.terminal.FloatingTerminalWindowControls.openChat',
        'Open Chat in floating workspace'
      )
  const setActiveTabForWorktree = useAppStore((s) => s.setActiveTabForWorktree)
  const activateTab = useAppStore((s) => s.activateTab)
  const maximizeShortcutLabel = useOptionalShortcutLabel('floatingWorkspace.maximize')
  const minimizeShortcutLabel = useOptionalShortcutLabel('floatingWorkspace.minimize')

  const disabledTuiAgents = useAppStore(
    (s) => s.settings?.disabledTuiAgents ?? DEFAULT_DISABLED_TUI_AGENTS
  )
  const defaultAgent =
    defaultTuiAgent &&
    defaultTuiAgent !== 'blank' &&
    isTuiAgentEnabled(defaultTuiAgent, disabledTuiAgents)
      ? defaultTuiAgent
      : null
  const defaultAgentLabel = defaultAgent
    ? (getAgentCatalog().find(({ id }) => id === defaultAgent)?.label ?? defaultAgent)
    : null

  const launchDefaultChat = useCallback(
    (engine?: StructuredAgentId, launchOverrides?: AgentLaunchOverrides) => {
      const request: LaunchChatInNewTabArgs = {
        worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
        ...(engine ? { engine } : {}),
        ...(launchOverrides ? { launchOverrides } : {}),
        launchSource: 'shortcut'
      }
      void launchChatInNewTab(request).then((outcome) => {
        if (outcome.kind === 'refused') {
          reportChatLaunchRefusal(outcome, request)
        }
      })
    },
    []
  )

  const launchDefaultAgent = useCallback(
    (agent: TuiAgent, launchOverrides?: AgentLaunchOverrides) => {
      // Why: the shared launcher owns the startup plan, the route and the tab identity, so this
      // button stays one more caller of it rather than a second copy of new-agent-tab startup.
      const result = launchAgentInNewTab({
        requestId: newAgentLaunchRequestId(),
        requestedSurface: 'terminal',
        agent,
        ...(launchOverrides ? { launchOverrides } : {}),
        worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
        launchSource: 'shortcut',
        // Why: `agent-auto-ack-targets` relies on the floating panel's active tab never becoming the
        // global `activeTabId`; activating here would also flip the main view off an open editor.
        // This selects within the floating group below instead.
        activate: false
      })
      if (!result) {
        toast.error(
          translate(
            'auto.components.floating.terminal.FloatingTerminalWindowControls.82da3701e7',
            'Could not build launch command for {{value0}}.',
            { value0: getAgentCatalog().find(({ id }) => id === agent)?.label ?? agent }
          )
        )
        return
      }
      if (result.surface.kind !== 'local-terminal') {
        return
      }
      // Why: the floating panel renders its visible tab from the unified group's
      // activeTabId. setActiveTabForWorktree only writes activeTabIdByWorktree, so
      // the new agent tab would be appended but never selected/focused. activateTab
      // selects it within the group, matching the empty-state tab creators.
      setActiveTabForWorktree(FLOATING_TERMINAL_WORKTREE_ID, result.surface.tabId)
      activateTab(result.surface.tabId)
      focusTerminalTabSurface(result.surface.tabId)
    },
    [activateTab, setActiveTabForWorktree]
  )

  return (
    <div className="flex items-center gap-1 px-2" data-floating-terminal-no-drag>
      {opensChat ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              className={controlButtonClassName}
              aria-label={chatActionLabel}
              onClick={() => launchDefaultChat(piBoltDefault ? PI_BOLT_AGENT_ID : undefined)}
            >
              {piBoltDefault ? (
                <PluginAgentIcon agent={PI_BOLT_AGENT_ID} executionHostId="local" />
              ) : (
                <MessageSquare className="size-3.5" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {chatActionLabel}
          </TooltipContent>
        </Tooltip>
      ) : defaultAgent ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              className={controlButtonClassName}
              aria-label={translate(
                'auto.components.floating.terminal.FloatingTerminalWindowControls.648352c51f',
                'Open {{value0}} in floating workspace',
                { value0: defaultAgentLabel ?? defaultAgent }
              )}
              onClick={() => launchDefaultAgent(defaultAgent)}
            >
              <AgentIcon agent={defaultAgent} size={14} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {translate(
              'auto.components.floating.terminal.FloatingTerminalWindowControls.648352c51f',
              'Open {{value0}} in floating workspace',
              { value0: defaultAgentLabel ?? defaultAgent }
            )}
          </TooltipContent>
        </Tooltip>
      ) : null}
      <AgentLaunchPicker
        worktreeId={FLOATING_TERMINAL_WORKTREE_ID}
        value={
          piBoltDefault ? { agent: 'chat', engine: PI_BOLT_AGENT_ID } : { agent: defaultAgent }
        }
        allowChat
        inheritChatDefaults
        triggerIcon={<Bot className="size-3.5" />}
        ariaLabel={translate(
          'auto.components.floating.terminal.FloatingTerminalWindowControls.a45fc5f123',
          'Configure a new agent in the floating workspace'
        )}
        triggerClassName={controlButtonClassName}
        onValueChange={(pick) => {
          if (pick.agent === 'chat') {
            launchDefaultChat(pick.engine, pick.overrides)
          } else if (isTuiAgent(pick.agent)) {
            launchDefaultAgent(pick.agent, pick.overrides)
          }
        }}
      />
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            className={controlButtonClassName}
            aria-label={
              maximized
                ? translate(
                    'auto.components.floating.terminal.FloatingTerminalWindowControls.1c79cba25d',
                    'Restore floating workspace'
                  )
                : translate(
                    'auto.components.floating.terminal.FloatingTerminalWindowControls.3f4ca29961',
                    'Maximize floating workspace'
                  )
            }
            aria-pressed={maximized}
            onClick={onToggleMaximized}
          >
            {maximized ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {maximized
            ? withShortcutHint(
                translate(
                  'auto.components.floating.terminal.FloatingTerminalWindowControls.b5686fee1e',
                  'Restore'
                ),
                maximizeShortcutLabel
              )
            : withShortcutHint(
                translate(
                  'auto.components.floating.terminal.FloatingTerminalWindowControls.109870e023',
                  'Maximize'
                ),
                maximizeShortcutLabel
              )}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            className={controlButtonClassName}
            aria-label={translate(
              'auto.components.floating.terminal.FloatingTerminalWindowControls.1bbaa0302f',
              'Minimize floating workspace'
            )}
            onClick={onMinimize}
          >
            <Minus className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {withShortcutHint(
            translate(
              'auto.components.floating.terminal.FloatingTerminalWindowControls.2f6054342c',
              'Minimize'
            ),
            minimizeShortcutLabel
          )}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
