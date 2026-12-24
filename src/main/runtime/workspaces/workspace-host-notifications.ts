import { getRepoRoutingConnectionId, LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import type { DetectedWorktreeListResult } from '../../../shared/worktree/types'
import type { QuirkyRuntimeWithHydrateHeadlessMobileSessionTabsFromWorkspaceSession } from '../session-tabs/mobile-session-hydration'
import type { QuirkyRuntimeWithBuildHeadlessMobileSessionBrowserTabs } from '../session-lifecycle/projection/build-headless-mobile-session-browser-tabs'
import type { QuirkyRuntimeWithScheduleMobileSessionTabsChanged } from '../session-tabs/session-tabs-change-publication'
import type { RuntimeWorkspaceRepoScanRefresh } from './workspace-repo-scan-refresh'
import { QuirkyRuntimeWithGetStatus } from '../quirky-runtime-get-status'
import type { SshConnectionState } from '../../../shared/ssh-types'
import { getPublicSshState } from '../public-ssh-state'
import { splitWorktreeId } from '../../../shared/worktree/id'
import type { CreateWorktreeResult } from '../../../shared/worktree/create-types'
import type { WorktreeStartupLaunch } from '../../../shared/worktree/launch-types'
import type { RuntimeNavigationTarget } from '../../../shared/runtime-navigation'
import { navigationTargetsClients, navigationTargetsHost } from '../../../shared/runtime-navigation'
import { toRuntimeActivateWorktreeEvent } from '../../../shared/runtime-client-events'
import type { AgentBrowserBridge } from '../../browser/agent-browser-bridge'
import type { BrowserBackend } from '../../browser/browser-backend'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'

export abstract class QuirkyRuntimeWithNotifySshStateChanged extends QuirkyRuntimeWithGetStatus {
  protected abstract hydrateHeadlessMobileSessionTabsFromWorkspaceSession(
    ...args: Parameters<
      QuirkyRuntimeWithHydrateHeadlessMobileSessionTabsFromWorkspaceSession['hydrateHeadlessMobileSessionTabsFromWorkspaceSession']
    >
  ): ReturnType<
    QuirkyRuntimeWithHydrateHeadlessMobileSessionTabsFromWorkspaceSession['hydrateHeadlessMobileSessionTabsFromWorkspaceSession']
  >
  protected abstract refreshMobileSessionPtyRecords(
    ...args: Parameters<
      QuirkyRuntimeWithBuildHeadlessMobileSessionBrowserTabs['refreshMobileSessionPtyRecords']
    >
  ): ReturnType<
    QuirkyRuntimeWithBuildHeadlessMobileSessionBrowserTabs['refreshMobileSessionPtyRecords']
  >
  protected abstract notifyMobileSessionTabsChangedNow(
    ...args: Parameters<
      QuirkyRuntimeWithScheduleMobileSessionTabsChanged['notifyMobileSessionTabsChangedNow']
    >
  ): ReturnType<
    QuirkyRuntimeWithScheduleMobileSessionTabsChanged['notifyMobileSessionTabsChangedNow']
  >
  protected abstract invalidateSshWorktreeScanCacheInternal(
    ...args: Parameters<RuntimeWorkspaceRepoScanRefresh['invalidateSshWorktreeScanCacheInternal']>
  ): ReturnType<RuntimeWorkspaceRepoScanRefresh['invalidateSshWorktreeScanCacheInternal']>

  abstract invalidateResolvedWorktreeCache(): void
  abstract invalidateWorktreeScanCacheForRepo(repoId: string): void

  private static readonly MAX_SSH_RELAY_RECOVERY_GENERATIONS = 512
  private sshRelayRecoveryGenerationSequence = 0
  // Why: SSH state changes originate in main's ssh handlers, not in runtime
  // methods, so they need a public entry point onto the client-event stream.
  notifySshStateChanged(targetId: string, state: SshConnectionState): void {
    this.bumpSshRelayRecoveryGeneration(targetId)
    this.invalidateSshWorktreeScanCache(targetId)
    if (state.status !== 'connected') {
      this.legacyWorkerRecovery.cancelScope(`ssh:${targetId}`)
    }
    this.emitClientEvent({ type: 'sshStateChanged', targetId, state: getPublicSshState(state)! })
  }

  notifySshRelayReady(targetId: string): void {
    const generation = this.bumpSshRelayRecoveryGeneration(targetId)
    const publish = async (): Promise<void> => {
      try {
        await this.publishRecoveredSshMobileSessionTabs(targetId, generation)
      } catch (error) {
        if (this.sshRelayRecoveryGenerationByTargetId.get(targetId) === generation) {
          console.warn('[runtime] failed to publish recovered SSH session tabs', {
            targetId,
            error
          })
        }
      }
    }
    const initialPublication = publish()
    void initialPublication
    void this.refreshRestoredOrchestrationAuthority(targetId)
      .then(() =>
        this.reconcileLegacyWorkerTerminals({
          connectionId: targetId,
          materializeRenderer: this.notifier !== null
        })
      )
      .then(async () => {
        await initialPublication
        await publish()
      })
      .catch((error) => {
        if (this.sshRelayRecoveryGenerationByTargetId.get(targetId) !== generation) {
          return
        }
        console.warn('[orchestration] legacy worker reconcile failed on relay ready', {
          targetId,
          error
        })
      })
  }

  protected bumpSshRelayRecoveryGeneration(targetId: string): number {
    const generation = ++this.sshRelayRecoveryGenerationSequence
    this.sshRelayRecoveryGenerationByTargetId.set(targetId, generation)
    while (
      this.sshRelayRecoveryGenerationByTargetId.size >
      QuirkyRuntimeWithNotifySshStateChanged.MAX_SSH_RELAY_RECOVERY_GENERATIONS
    ) {
      const oldest = this.sshRelayRecoveryGenerationByTargetId.keys().next()
      if (oldest.done) {
        break
      }
      this.sshRelayRecoveryGenerationByTargetId.delete(oldest.value)
    }
    return generation
  }

  protected async publishRecoveredSshMobileSessionTabs(
    targetId: string,
    generation: number
  ): Promise<void> {
    const repoIds = new Set(
      (this.store?.getRepos() ?? [])
        .filter((repo) => getRepoRoutingConnectionId(repo) === targetId)
        .map((repo) => repo.id)
    )
    if (repoIds.size === 0) {
      return
    }
    const worktreeIds = new Set<string>()
    for (const worktreeId of [
      ...this.getKnownWorkspaceSessionWorktreeIds(),
      ...this.mobileSessionTabsByWorktree.keys()
    ]) {
      const parsed = splitWorktreeId(worktreeId)
      if (parsed && repoIds.has(parsed.repoId)) {
        worktreeIds.add(worktreeId)
      }
    }
    if (worktreeIds.size === 0) {
      return
    }

    // Why: relay readiness follows PTY reattach; rebuild the HUB-owned panes before paired clients consume the connected event.
    for (const worktreeId of worktreeIds) {
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
        allowAttachedWindow: true,
        onlyRuntimeOwnedTerminals: true
      })
    }
    await this.refreshMobileSessionPtyRecords()
    if (this.sshRelayRecoveryGenerationByTargetId.get(targetId) !== generation) {
      return
    }
    for (const worktreeId of worktreeIds) {
      this.notifyMobileSessionTabsChangedNow(worktreeId, ++this.mobileSessionTabsChangeSequence)
    }
  }

  invalidateSshWorktreeScanCache(targetId: string): void {
    this.invalidateSshWorktreeScanCacheInternal(targetId)
  }

  // Why: renderer-initiated meta updates intentionally skip the renderer
  // notifier (the renderer already applied them optimistically), but remote
  // clients hold no optimistic copy and need the invalidation event.
  notifyWorktreesChangedForRemoteClients(repoId: string): void {
    this.invalidateResolvedWorktreeCache()
    this.emitClientEvent({ type: 'worktreesChanged', repoId })
  }

  /** A background removal started or ended; callers invalidate Git scans separately when Git mutated. */
  publishWorktreeRemovalChange(repoId: string): void {
    this.invalidateResolvedWorktreeCache()
    this.notifyWorktreesChanged(repoId, { invalidateGitScans: false })
  }

  // Why: structural catalog changes require a fresh Git scan; renderer metadata edits do not.
  notifyWorktreeCatalogChangedForRemoteClients(repoId: string): void {
    this.invalidateWorktreeScanCacheForRepo(repoId)
    const matchingRepos = this.store?.getRepos().filter((repo) => repo.id === repoId) ?? []
    if (matchingRepos.length !== 1 || matchingRepos[0]?.connectionId) {
      return
    }
    this.notifyWorktreesChangedForRemoteClients(repoId)
  }

  /**
   * The desktop window scans for itself, so it can list a checkout made outside Quirky before this
   * runtime's cached scan does. Paired clients read that scan, and nothing else tells them to re-list.
   */
  noteWindowWorktreeListing(listing: DetectedWorktreeListResult): void {
    const scan = this.worktreeScanCache.get(`${listing.repoId}\0${LOCAL_EXECUTION_HOST_ID}`)
    if (!listing.authoritative || !scan?.result.ok) {
      return
    }
    const scanned = new Set(scan.result.worktrees.map((worktree) => worktree.path))
    if (listing.worktrees.some((worktree) => !scanned.has(worktree.path))) {
      this.notifyWorktreeCatalogChangedForRemoteClients(listing.repoId)
    }
  }

  // Why: host-local repo IPC mutations never enter runtime methods, so paired
  // clients need an explicit catalog invalidation; the local renderer already
  // got its own repos:changed and must not be re-notified (#11994).
  notifyReposChangedForRemoteClients(): void {
    this.emitClientEvent({ type: 'reposChanged' })
  }

  // Why: browser profiles change in main's session registry, outside runtime methods.
  notifyBrowserProfilesChanged(): void {
    this.notifier?.browserProfilesChanged?.()
    this.emitClientEvent({ type: 'browserProfilesChanged' })
  }

  /** `setup` and `defaultTabs` go to the host window only: main tried and failed to start them. */
  protected notifyActivateWorktree(
    repoId: string,
    worktreeId: string,
    setup?: CreateWorktreeResult['setup'],
    startup?: WorktreeStartupLaunch,
    defaultTabs?: CreateWorktreeResult['defaultTabs'],
    navigationTarget?: RuntimeNavigationTarget,
    providesInitialSurface?: boolean
  ): void {
    const navigation = navigationTarget ?? 'host'
    if (navigationTargetsHost(navigation)) {
      this.notifyHostActivateWorktree(
        repoId,
        worktreeId,
        setup,
        startup,
        defaultTabs,
        providesInitialSurface
      )
    }
    if (navigationTargetsClients(navigation)) {
      this.notifyClientsActivateWorktree(
        repoId,
        worktreeId,
        startup,
        navigation,
        providesInitialSurface
      )
    }
  }

  protected notifyHostActivateWorktree(
    repoId: string,
    worktreeId: string,
    setup?: CreateWorktreeResult['setup'],
    startup?: WorktreeStartupLaunch,
    defaultTabs?: CreateWorktreeResult['defaultTabs'],
    providesInitialSurface?: boolean
  ): void {
    this.notifier?.activateWorktree(
      repoId,
      worktreeId,
      setup,
      startup,
      defaultTabs,
      ...(providesInitialSurface ? ([true] as const) : [])
    )
  }

  protected notifyClientsActivateWorktree(
    repoId: string,
    worktreeId: string,
    startup?: WorktreeStartupLaunch,
    navigation: RuntimeNavigationTarget = 'clients',
    providesInitialSurface?: boolean
  ): void {
    this.emitClientEvent(
      toRuntimeActivateWorktreeEvent(
        repoId,
        worktreeId,
        undefined,
        startup,
        undefined,
        navigation,
        providesInitialSurface
      )
    )
  }

  setAgentBrowserBridge(bridge: AgentBrowserBridge | null): void {
    this.agentBrowserBridge = bridge
  }

  getAgentBrowserBridge(): AgentBrowserBridge | null {
    return this.agentBrowserBridge
  }

  setOffscreenBrowserBackend(backend: BrowserBackend | null): void {
    this.offscreenBrowserBackend = backend
  }

  getOffscreenBrowserBackend(): BrowserBackend | null {
    return this.offscreenBrowserBackend
  }

  setEmulatorBridge(bridge: EmulatorBridge | null): void {
    this.emulatorBridge = bridge
  }

  getEmulatorBridge(): EmulatorBridge | null {
    return this.emulatorBridge
  }
}
