import { PluginStatusSlots } from '../plugin-tab/PluginNativeSlots'
import { PanelsTopLeft, RefreshCw } from 'lucide-react'
import React from 'react'
import { useTranslation } from 'react-i18next'
import { lazyWithRetry } from '@/lib/lazy-with-retry'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { UsageRosterPanel } from './UsageRosterPanel'
import {
  STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS,
  shouldOpenStatusBarContextMenu
} from './status-bar-context-menu-policy'
import { StatusBarUsageEmptyCta } from './StatusBarUsageEmptyCta'
import { StatusBarUsageChangeNotices } from './StatusBarUsageChangeNotices'
import { UpdateStatusSegment } from './UpdateStatusSegment'
import { AgentCliUpdateStatusSegment } from './AgentCliUpdateStatusSegment'
import { SkillUpdateStatusSegment } from './SkillUpdateStatusSegment'
import { NativeChatResumeStatusSegment } from './NativeChatResumeStatusSegment'
import { AvatarStatusSegment } from '../avatar/AvatarStatusSegment'
import { AvatarWorkspaceLauncherMenu } from '../avatar/AvatarWorkspaceLauncherMenu'
import { CaffeinateStatusSegment } from './CaffeinateStatusSegment'
import { RemoteServerUpdateStatusSegment } from './RemoteServerUpdateStatusSegment'
import { GitBlameStatusSegment } from './GitBlameStatusSegment'
import { TOGGLE_FLOATING_TERMINAL_EVENT } from '@/lib/floating-terminal'
import { FloatingTerminalIconContextMenu } from '@/components/floating-terminal/FloatingTerminalIconContextMenu'
import { ClaudeSwitcherMenu } from './ClaudeSwitcherMenu'
import { CodexSwitcherMenu } from './CodexSwitcherMenu'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/close-all-context-menus'
import { ProviderSegment, UsageOverflowChip, getUsageTone } from './StatusBarProviderSegment'
import {
  UsageUnitLabel,
  getUsageUnitLabelState,
  usageChipShowsPercentage
} from './usage-unit-label'
import { getStatusBarUsageSections } from './status-bar-usage-sections'
import { getProviderDisplayName } from './tooltip'
import { formatUsagePercentageLabel } from './usage-percentage-label'
import type { ProviderRateLimits } from '../../../../shared/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../shared/usage-percentage-display'
import { useStatusBarController } from './use-status-bar-controller'
import { isOwnerNotSetUpPlaceholder } from './owner-usage-rate-limits'
import { StatusBarVisibilityMenu } from './StatusBarVisibilityMenu'
import { isPairedWebClientWindow } from '@/lib/desktop-window-chrome'

const PetStatusSegment = lazyWithRetry(() =>
  import('./PetStatusSegment').then((module) => ({ default: module.PetStatusSegment }))
)
const ResourceUsageStatusSegment = lazyWithRetry(() =>
  import('./ResourceUsageStatusSegment').then((module) => ({
    default: module.ResourceUsageStatusSegment
  }))
)
const PortsStatusSegment = lazyWithRetry(() =>
  import('./PortsStatusSegment').then((module) => ({ default: module.PortsStatusSegment }))
)
const SshStatusSegment = lazyWithRetry(() =>
  import('./SshStatusSegment').then((module) => ({ default: module.SshStatusSegment }))
)

export type StatusBarProps = {
  floatingTerminalOpen: boolean
}

function UsageChipTooltipRows({
  providers,
  display
}: {
  providers: readonly ProviderRateLimits[]
  display: UsagePercentageDisplay
}): React.JSX.Element {
  return (
    <>
      {providers.map((provider) => {
        const headline = getStatusBarUsageSections(provider, 'compact')[0]
        if (!headline) {
          return null
        }
        const name = getProviderDisplayName(provider.provider)
        return (
          <div key={provider.provider}>
            {headline.label.startsWith(name) ? headline.label : `${name} ${headline.label}`}
            {' · '}
            {formatUsagePercentageLabel(headline.window.usedPercent, display)}
          </div>
        )
      })}
    </>
  )
}

export function StatusBarSurface({
  floatingTerminalOpen
}: StatusBarProps): React.JSX.Element | null {
  // Memoized labels still need to follow language changes.
  useTranslation()
  const controller = useStatusBarController(floatingTerminalOpen)
  if (!controller) {
    return null
  }
  const {
    avatarWorkspaceEnabled,
    anyFetching,
    anyVisible,
    barRef,
    canSignInFromUsageRow,
    collapseUsage,
    collapsedUsageProviders,
    compact,
    floatingTerminalActionLabel,
    floatingTerminalShortcut,
    handleManageAccounts,
    handleOpenProviderAccounts,
    handleRefresh,
    handleUsageDetails,
    handleUsageMenuOpenChange,
    hasVisibleUsageMeters,
    isEmptyUsageState,
    isRefreshing,
    ownerUsage,
    overflowing,
    petEnabled,
    remoteOwner,
    rosterProviders,
    segmentsIconOnly,
    segmentsRef,
    setMenuOpen,
    setMenuPoint,
    setStatusBarUsageMode,
    showEmptyUsageCta,
    showFloatingTerminalToggle,
    showFloatingWorkspaceAttentionDot,
    showPorts,
    showResourceUsage,
    showSsh,
    statusBarUsageMode,
    usageMenuFocusHandoff,
    usageMenuOpen,
    usagePercentageDisplay,
    usageRef,
    usageTightestOnly
  } = controller
  const LauncherMenu = avatarWorkspaceEnabled
    ? AvatarWorkspaceLauncherMenu
    : FloatingTerminalIconContextMenu
  const usageMode = usageTightestOnly ? 'compact' : statusBarUsageMode
  const unitLabelState = getUsageUnitLabelState(rosterProviders, collapsedUsageProviders, usageMode)
  const usageHostLabel = remoteOwner
    ? translate(
        'auto.components.status.bar.StatusBarUsageEmptyCta.remoteTitle',
        'Usage on {{host}}',
        {
          host: remoteOwner.label
        }
      )
    : translate('auto.components.status.bar.StatusBar.localUsageHost', 'Usage on this device')

  return (
    <div
      ref={barRef}
      // Why: one line at any width — density steps down first. overflow-clip (not hidden) so focus can't scroll the bar; the clip margin spares focus rings and badge dots.
      className="flex items-center h-6 min-h-[24px] px-3 gap-4 overflow-clip [overflow-clip-margin:3px] whitespace-nowrap border-t border-border bg-[var(--bg-titlebar,var(--card))] text-xs select-none shrink-0 relative"
      onContextMenuCapture={(event) => {
        if (!shouldOpenStatusBarContextMenu(event.target)) {
          return
        }
        // Why: mirror the app-wide right-click pattern — close peer menus, then anchor a hidden trigger at the cursor so re-clicks reposition.
        event.preventDefault()
        window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
        const bounds = event.currentTarget.getBoundingClientRect()
        setMenuPoint({ x: event.clientX - bounds.left, y: event.clientY - bounds.top })
        setMenuOpen(true)
      }}
    >
      <PluginStatusSlots />
      {/* Why: usage gives way first — what it drops stays one click away in its popover. */}
      <div
        className="status-bar-usage-cluster flex min-w-0 flex-1 items-center overflow-clip [overflow-clip-margin:3px]"
        data-overflowing={overflowing}
      >
        <div ref={usageRef} className="flex shrink-0 items-center gap-3">
          {isEmptyUsageState ? (
            showEmptyUsageCta ? (
              <StatusBarUsageEmptyCta remoteOwner={remoteOwner} />
            ) : null
          ) : hasVisibleUsageMeters ? (
            // Consolidated roster pill → opens the all-agents Usage popover (mock parity).
            <StatusBarUsageChangeNotices hasVisibleUsageMeters={hasVisibleUsageMeters}>
              <DropdownMenu
                open={usageMenuOpen}
                onOpenChange={handleUsageMenuOpenChange}
                modal={false}
              >
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        className="inline-flex items-center gap-3 rounded px-1 py-0.5 hover:bg-accent/70"
                        aria-label={translate(
                          'auto.components.status.bar.UsageRosterPanel.title',
                          'Usage'
                        )}
                      >
                        {unitLabelState !== 'absent' ? (
                          <UsageUnitLabel
                            collapsed={unitLabelState === 'collapsed'}
                            compact={statusBarUsageMode === 'compact'}
                            display={usagePercentageDisplay}
                          />
                        ) : null}
                        {rosterProviders.map((p) => (
                          // Why: collapsed chips leave the row but stay measurable, so the density hook can bring them back.
                          <span
                            key={p.provider}
                            data-usage-chip={p.provider}
                            data-usage-urgent={getUsageTone(p) === 'urgent'}
                            data-usage-percentage={usageChipShowsPercentage(p, usageMode)}
                            data-usage-collapsed={collapsedUsageProviders.includes(p.provider)}
                            aria-hidden={collapsedUsageProviders.includes(p.provider)}
                            className="inline-flex data-[usage-collapsed=true]:invisible data-[usage-collapsed=true]:absolute"
                          >
                            <ProviderSegment
                              p={p}
                              compact={compact}
                              display={usagePercentageDisplay}
                              mode={usageMode}
                              barMode={statusBarUsageMode}
                            />
                          </span>
                        ))}
                        {collapseUsage ? (
                          <UsageOverflowChip
                            providerCount={rosterProviders.length}
                            hidden={rosterProviders.filter((p) =>
                              collapsedUsageProviders.includes(p.provider)
                            )}
                            display={usagePercentageDisplay}
                          />
                        ) : null}
                      </button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    {usageHostLabel}
                    {usageMode === 'compact' ? (
                      <UsageChipTooltipRows
                        providers={rosterProviders}
                        display={usagePercentageDisplay}
                      />
                    ) : null}
                  </TooltipContent>
                </Tooltip>
                <DropdownMenuContent
                  {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
                  side="top"
                  align="start"
                  sideOffset={8}
                  // Keep the popover (and its drill-in submenus) above the status
                  // bar instead of overlapping it — bottom padding ≈ footer height.
                  collisionPadding={{ top: 8, bottom: 32, left: 8, right: 8 }}
                  className="w-[360px] p-0"
                  onPointerDownOutside={usageMenuFocusHandoff.onPointerDownOutside}
                  onCloseAutoFocus={usageMenuFocusHandoff.onCloseAutoFocus}
                >
                  <UsageRosterPanel
                    providers={rosterProviders}
                    display={usagePercentageDisplay}
                    statusBarUsageMode={statusBarUsageMode}
                    onStatusBarUsageModeChange={setStatusBarUsageMode}
                    isRefreshing={isRefreshing || anyFetching}
                    onRefresh={handleRefresh}
                    onOpenProvider={handleOpenProviderAccounts}
                    onSignIn={handleOpenProviderAccounts}
                    canSignIn={canSignInFromUsageRow}
                    onManageAccounts={handleManageAccounts}
                    onUsageDetails={handleUsageDetails}
                    renderRow={(p, rowNode) => {
                      // Why: a placeholder has nothing to drill into; its row opens the host's accounts.
                      if (isOwnerNotSetUpPlaceholder(p)) {
                        return null
                      }
                      // Every provider drills into its detail panel (parity with the
                      // per-provider dropdowns on main); Claude/Codex additionally get
                      // the account switcher + runtime toggle + Codex reset credits.
                      if (p.provider === 'claude') {
                        return (
                          <ClaudeSwitcherMenu
                            claude={p}
                            compact={compact}
                            iconOnly={false}
                            asSubmenu
                            triggerContent={rowNode}
                          />
                        )
                      }
                      if (p.provider === 'codex') {
                        return (
                          <CodexSwitcherMenu
                            key={remoteOwner ? `environment:${remoteOwner.environmentId}` : 'local'}
                            ownerUsage={ownerUsage}
                            codex={p}
                            compact={compact}
                            iconOnly={false}
                            asSubmenu
                            triggerContent={rowNode}
                          />
                        )
                      }
                      return (
                        <ProviderDetailsMenu
                          provider={p}
                          compact={compact}
                          iconOnly={false}
                          asSubmenu
                          triggerContent={rowNode}
                          ariaLabel={translate(
                            'auto.components.status.bar.UsageRosterPanel.openDetails',
                            'Open usage details'
                          )}
                        />
                      )
                    }}
                  />
                </DropdownMenuContent>
              </DropdownMenu>
            </StatusBarUsageChangeNotices>
          ) : null}
          {anyVisible && !isEmptyUsageState && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  onClick={handleRefresh}
                  disabled={isRefreshing}
                  className="p-0.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40"
                  aria-label={translate(
                    'auto.components.status.bar.StatusBar.3325d996cb',
                    'Refresh rate limits'
                  )}
                >
                  <RefreshCw
                    size={11}
                    className={isRefreshing || anyFetching ? 'animate-spin' : ''}
                  />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={6}>
                {translate('auto.components.status.bar.StatusBar.c8857b40f7', 'Refresh usage data')}
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Why: attention segments never clip; below the tightest density they scroll rather than vanish. */}
      <div
        className="min-w-0 data-[overflowing=true]:overflow-x-auto data-[overflowing=true]:scrollbar-none"
        data-overflowing={overflowing}
      >
        <div ref={segmentsRef} className="flex w-max items-center gap-3">
          {!isPairedWebClientWindow() ? (
            <CaffeinateStatusSegment iconOnly={segmentsIconOnly} />
          ) : null}
          <RemoteServerUpdateStatusSegment iconOnly={segmentsIconOnly} />
          <AgentCliUpdateStatusSegment iconOnly={segmentsIconOnly} />
          <SkillUpdateStatusSegment iconOnly={segmentsIconOnly} />
          <NativeChatResumeStatusSegment iconOnly={segmentsIconOnly} />
          <UpdateStatusSegment compact={compact} iconOnly={segmentsIconOnly} />
          <GitBlameStatusSegment iconOnly={segmentsIconOnly} />
          <React.Suspense fallback={null}>
            {petEnabled ? <PetStatusSegment /> : null}
            {showResourceUsage ? (
              <ResourceUsageStatusSegment compact={compact} iconOnly={segmentsIconOnly} />
            ) : null}
            {showPorts ? (
              <PortsStatusSegment compact={compact} iconOnly={segmentsIconOnly} />
            ) : null}
            {showSsh ? <SshStatusSegment compact={compact} iconOnly={segmentsIconOnly} /> : null}
          </React.Suspense>
          {showFloatingTerminalToggle && (
            <LauncherMenu currentLocation="status-bar" className="relative">
              {avatarWorkspaceEnabled ? (
                <AvatarStatusSegment iconOnly={segmentsIconOnly} />
              ) : (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      className="relative inline-flex size-5 cursor-pointer items-center justify-center rounded border border-border bg-secondary text-secondary-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground"
                      data-floating-terminal-toggle
                      aria-label={
                        showFloatingWorkspaceAttentionDot
                          ? translate(
                              'auto.components.status.bar.StatusBar.floatingTerminalNewActivity',
                              '{{label}}, new activity',
                              { label: floatingTerminalActionLabel }
                            )
                          : floatingTerminalActionLabel
                      }
                      onClick={() => {
                        window.dispatchEvent(new CustomEvent(TOGGLE_FLOATING_TERMINAL_EVENT))
                      }}
                    >
                      <PanelsTopLeft className="size-3.5" />
                      {showFloatingWorkspaceAttentionDot ? (
                        // Why: amber = Quirky's "needs attention" convention; ring matches the fill so the dot reads on the icon.
                        <span
                          aria-hidden
                          data-floating-terminal-attention
                          className="pointer-events-none absolute right-0.5 top-0.5 size-1.5 rounded-full bg-status-warning ring-1 ring-secondary"
                        />
                      ) : null}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={6}>
                    {floatingTerminalActionLabel} ({floatingTerminalShortcut})
                  </TooltipContent>
                </Tooltip>
              )}
            </LauncherMenu>
          )}
        </div>
      </div>

      <StatusBarVisibilityMenu controller={controller} />
    </div>
  )
}
