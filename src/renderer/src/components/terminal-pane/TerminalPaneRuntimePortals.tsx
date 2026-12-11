import { useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useAppStore } from '@/store'
import { focusTerminalTabSurface } from '@/lib/focus-terminal-tab-surface'
import CodexRestartChip from '../CodexRestartChip'
import { CodexSharedServerBanner } from './CodexSharedServerBanner'
import { ClaudeOldTerminalBanner } from './ClaudeOldTerminalBanner'
import { ClaudeDiffPanelNoticeBanner } from './ClaudeDiffPanelNoticeBanner'
import { NewerDaemonHoldBanner } from './NewerDaemonHoldBanner'
import { QUIRKY_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/layout-owner-switch'
import { TerminalSshReconnectOverlay } from './TerminalSshReconnectOverlay'
import {
  selectManagedPairingRefusedEnvironmentId,
  selectManagedServerReplaced,
  useManagedPairingRefusedEnvironmentId,
  useManagedServerReplaced
} from './use-managed-pairing-refused'
import { DelayedRemoteRuntimeReconnectBanner } from './TerminalRemoteRuntimeReconnectBanner'
import { TerminalProcessExitOverlay } from './TerminalProcessExitOverlay'
import { MobileDriverOverlay } from './MobileDriverOverlay'
import { HeldPaneRemoteViewportChip } from './RemoteViewportHeldChip'
import { getDriverForPty } from '@/lib/pane-manager/mobile-driver-state'
import { getFitOverrideForPty } from '@/lib/pane-manager/mobile-fit-overrides'
import { shouldShowMobileDriverOverlay } from './mobile-driver-overlay-visibility'
import { shouldChatTakeOverMobileSurface } from '../native-chat/native-chat-send-eligibility'
import type { TerminalPaneController } from './use-terminal-pane-controller'

export function TerminalPaneCodexRestartPortals({
  controller
}: {
  controller: TerminalPaneController
}): React.JSX.Element {
  const {
    activePane,
    isActive,
    isVisible,
    managedPanes,
    managerRef,
    paneTransportsRef,
    savedLayout,
    tabId
  } = controller
  return (
    <>
      {managedPanes.map((pane) => {
        // Why the saved fallback: a restored pane's transport has no pty id until it reattaches.
        const ptyId =
          paneTransportsRef.current.get(pane.id)?.getPtyId() ??
          savedLayout.ptyIdsByLeafId?.[pane.leafId]
        const holdBanner = (
          <NewerDaemonHoldBanner
            key={`newer-daemon-hold-${pane.id}-${ptyId}`}
            tabId={tabId}
            leafId={pane.leafId}
          />
        )
        if (!ptyId) {
          // Switch point: a server's held pane has no terminal handle to bind until it reopens.
          return QUIRKY_LAYOUT_OWNER_IS_MAIN
            ? createPortal(holdBanner, pane.container, `codex-restart-${pane.id}`)
            : null
        }
        return createPortal(
          <>
            <CodexRestartChip
              key={`codex-restart-${pane.id}-${ptyId}`}
              isVisible={isVisible}
              ptyId={ptyId}
              onReturnFocus={() => {
                managerRef.current?.setActivePane(pane.id, { focus: false })
                focusTerminalTabSurface(tabId, pane.leafId)
              }}
              shouldFocus={isActive && isVisible && activePane?.id === pane.id}
            />
            <CodexSharedServerBanner
              key={`codex-shared-server-${pane.id}-${ptyId}`}
              ptyId={ptyId}
              tabId={tabId}
              leafId={pane.leafId}
            />
            <ClaudeOldTerminalBanner
              key={`claude-old-terminal-${pane.id}-${ptyId}`}
              ptyId={ptyId}
              tabId={tabId}
              leafId={pane.leafId}
            />
            <ClaudeDiffPanelNoticeBanner
              key={`claude-diff-panel-notice-${pane.id}-${ptyId}`}
              ptyId={ptyId}
              tabId={tabId}
              leafId={pane.leafId}
              container={pane.container}
            />
            {holdBanner}
          </>,
          pane.container,
          `codex-restart-${pane.id}`
        )
      })}
    </>
  )
}

export function TerminalPaneProcessExitPortals({
  controller
}: {
  controller: TerminalPaneController
}): React.JSX.Element | null {
  const {
    handleCloseExitedPane,
    handleRestartExitedPane,
    isActive,
    managedPanes,
    paneProcessExitsByPaneId
  } = controller
  if (!isActive) {
    return null
  }
  return (
    <>
      {managedPanes.map((pane) => {
        const processExit = paneProcessExitsByPaneId[pane.id]
        if (!processExit) {
          return null
        }
        return createPortal(
          <TerminalProcessExitOverlay
            processExit={processExit}
            onRestart={() => handleRestartExitedPane(processExit)}
            onClose={() => handleCloseExitedPane(pane.id)}
          />,
          pane.container,
          `process-exit-${pane.id}`
        )
      })}
    </>
  )
}

export function TerminalPaneSshReconnectPortals({
  controller
}: {
  controller: TerminalPaneController
}): React.JSX.Element | null {
  const {
    managedPanes,
    showSshReconnectOverlay,
    sshReconnectEnvironmentId,
    sshReconnectError,
    sshReconnectStatus,
    sshReconnectTargetId,
    sshReconnectTargetLabel,
    sshReconnectTargetRemoved,
    worktreeId
  } = controller
  if (!showSshReconnectOverlay || !sshReconnectTargetId || !sshReconnectStatus) {
    return null
  }
  return (
    <>
      {managedPanes.map((pane) =>
        createPortal(
          <TerminalSshReconnectOverlay
            targetId={sshReconnectTargetId}
            targetLabel={sshReconnectTargetLabel}
            status={sshReconnectStatus}
            error={sshReconnectError}
            targetRemoved={sshReconnectTargetRemoved}
            worktreeId={worktreeId}
            sshOwnerEnvironmentId={sshReconnectEnvironmentId}
          />,
          pane.container,
          `ssh-reconnect-${pane.id}`
        )
      )}
    </>
  )
}

type TerminalPaneRecoveryController = Pick<
  TerminalPaneController,
  | 'isVisible'
  | 'paneTransportsRef'
  | 'ptyRecoveryStatesByPaneId'
  | 'showSshReconnectOverlay'
  | 'worktreeId'
> & {
  managedPanes: readonly Pick<TerminalPaneController['managedPanes'][number], 'container' | 'id'>[]
}

export function TerminalPaneRecoveryPortals({
  controller
}: {
  controller: TerminalPaneRecoveryController
}): React.JSX.Element | null {
  const { managedPanes, paneTransportsRef, ptyRecoveryStatesByPaneId, showSshReconnectOverlay } =
    controller
  const pairingRefusedEnvironmentId = useManagedPairingRefusedEnvironmentId(controller.worktreeId)
  const serverReplaced = useManagedServerReplaced(pairingRefusedEnvironmentId)
  if (showSshReconnectOverlay) {
    return null
  }
  return (
    <>
      {managedPanes.map((pane) => {
        const recoveryState = ptyRecoveryStatesByPaneId[pane.id]
        const transport = paneTransportsRef.current.get(pane.id)
        if (recoveryState?.reason === 'ownership') {
          return null
        }
        const environmentId = transport?.getRuntimeEnvironmentId?.() ?? null
        const transportState = transport?.getRecoveryState?.()
        const pairingRefused =
          environmentId !== null &&
          environmentId === pairingRefusedEnvironmentId &&
          transportState !== undefined &&
          transportState.phase !== 'ended' &&
          transportState.phase !== 'disposed'
        const awaitingSignIn = recoveryState?.reason === 'ssh-sign-in'
        const currentRecovery = () => {
          if (
            paneTransportsRef.current.get(pane.id) !== transport ||
            transport?.getRuntimeEnvironmentId?.() !== environmentId
          ) {
            return undefined
          }
          const latest = transport?.getRecoveryState?.()
          return latest &&
            latest.epoch === transportState?.epoch &&
            latest.reason !== 'ownership' &&
            latest.phase !== 'ended' &&
            latest.phase !== 'disposed'
            ? latest
            : undefined
        }
        const openReplacedServerSettings =
          pairingRefused && serverReplaced
            ? () => {
                const state = useAppStore.getState()
                if (
                  !currentRecovery() ||
                  selectManagedPairingRefusedEnvironmentId(state, controller.worktreeId) !==
                    environmentId ||
                  !selectManagedServerReplaced(state, environmentId)
                ) {
                  return
                }
                state.openSettingsTarget({
                  pane: 'servers',
                  repoId: null,
                  sectionId: environmentId
                })
                state.openSettingsPage()
              }
            : null
        return createPortal(
          <DelayedRemoteRuntimeReconnectBanner
            // Keep elapsed time on retry, but never carry it to a different owner.
            key={environmentId ?? controller.worktreeId}
            phase={recoveryState?.phase ?? (pairingRefused ? 'disconnected' : null)}
            visible={controller.isVisible}
            environmentId={environmentId}
            attachmentConfirmed={transportState?.phase === 'connected'}
            worktreeId={controller.worktreeId}
            waiting={recoveryState?.waiting}
            cause={recoveryState?.cause}
            onReconnect={() => {
              const latest = currentRecovery()
              if (!latest) {
                return
              }
              const state = useAppStore.getState()
              const refused = selectManagedPairingRefusedEnvironmentId(state, controller.worktreeId)
              const stillRefused = refused !== null && refused === environmentId
              if (
                pairingRefused !== stillRefused ||
                (!pairingRefused && awaitingSignIn !== (latest.reason === 'ssh-sign-in'))
              ) {
                return
              }
              if (!pairingRefused && !awaitingSignIn) {
                if (latest.phase === 'disconnected' || latest.waiting) {
                  transport?.retryRecovery?.()
                }
                return
              }
              if (!environmentId || selectManagedServerReplaced(state, environmentId)) {
                return
              }
              const pairing = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
              if (!pairing) {
                return
              }
              const revision = pairing.pairingRevision ?? pairing.createdAt
              // A refusal must not fall through to a pane retry (and another SSH prompt).
              void window.api.runtimeEnvironments
                .connect({ selector: environmentId })
                .then((response) => {
                  if (!response.ok || !currentRecovery()) {
                    return
                  }
                  const now = useAppStore.getState()
                  const currentPairing = now.runtimeEnvironments.find(
                    (entry) => entry.id === environmentId
                  )
                  // A repaired pairing publishes its own control-ready signal.
                  if (
                    (currentPairing?.pairingRevision ?? currentPairing?.createdAt) === revision &&
                    !selectManagedServerReplaced(now, environmentId) &&
                    (pairingRefused ||
                      selectManagedPairingRefusedEnvironmentId(now, controller.worktreeId) !==
                        environmentId)
                  ) {
                    transport?.retryRecovery?.()
                  }
                })
                .catch(() => undefined)
            }}
            pairingRefused={pairingRefused}
            awaitingSignIn={awaitingSignIn}
            onOpenReplacedServerSettings={openReplacedServerSettings}
          />,
          pane.container,
          `remote-runtime-reconnect-${pane.id}`
        )
      })}
    </>
  )
}

export function TerminalPaneMobileDriverPortals({
  controller
}: {
  controller: TerminalPaneController
}): React.JSX.Element {
  const {
    activePane,
    chatLeafId,
    effectiveChatViewMode,
    managedPanes,
    paneTransportsRef,
    restoreAllTerminalFits,
    restorePaneTerminalFit,
    searchOpen
  } = controller
  return (
    <>
      {managedPanes.map((pane) => {
        const ptyId = paneTransportsRef.current.get(pane.id)?.getPtyId()
        if (!ptyId) {
          return null
        }
        const driver = getDriverForPty(ptyId)
        const fitOverride = getFitOverrideForPty(ptyId)
        const fitMode = fitOverride?.mode ?? null
        const hasFitOverride = fitMode === 'mobile-fit'
        const paneSurface =
          effectiveChatViewMode && pane.leafId === chatLeafId ? 'chat' : 'terminal'
        if (!shouldShowMobileDriverOverlay(driver.kind, fitMode)) {
          // only held terminal panes mount the measuring chip; it yields the corner to an open find bar
          if (
            fitMode !== 'remote-desktop-fit' ||
            !fitOverride ||
            paneSurface !== 'terminal' ||
            (searchOpen && activePane?.id === pane.id)
          ) {
            return null
          }
          return createPortal(
            <HeldPaneRemoteViewportChip
              key={`remote-viewport-held-${pane.id}-${ptyId}`}
              pane={pane}
              ownerGrid={fitOverride}
              onFitHere={(grid) => {
                paneTransportsRef.current.get(pane.id)?.claimViewport?.(grid.cols, grid.rows)
                pane.terminal.focus()
              }}
            />,
            pane.container,
            `remote-viewport-held-${pane.id}`
          )
        }
        if (shouldChatTakeOverMobileSurface(paneSurface)) {
          return null
        }
        return createPortal(
          <MobileDriverOverlay
            key={`mobile-driver-${pane.id}-${ptyId}`}
            driver={driver}
            hasFitOverride={hasFitOverride}
            rootClassName="mobile-driver-banner"
            onAction={() => restorePaneTerminalFit(pane, ptyId)}
            onAllAction={() => restoreAllTerminalFits(pane)}
          />,
          pane.container,
          `mobile-driver-banner-${pane.id}`
        )
      })}
    </>
  )
}
