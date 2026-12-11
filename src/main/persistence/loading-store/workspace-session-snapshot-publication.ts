import type { PersistedState } from '../../../shared/persisted-state-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session-state-types'
import { sanitizeWorkspaceSessionTerminalRetirements } from '../../runtime/mobile-session-terminal-persistence-retirement'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../../../shared/execution-host'
import { setMigrationUnsupportedPty } from '../../agent-hooks/migration-unsupported-pty-state'
import { pruneLocalTerminalScrollbackBuffers } from '../../../shared/workspace-session-terminal-buffers'
import { pruneWorkspaceSessionBrowserHistory } from '../../../shared/workspace-session-browser-history'
import { migrateWorkspaceSessionTerminalScrollbackSnapshots } from '../../terminal-scrollback-snapshots'
import { migrateWorkspaceSessionTerminalScrollbackSnapshotsAsync } from '../../terminal-scrollback-snapshot-async-migration'
import { preserveRuntimeAuthoredWorkspaceSessionFields } from '../runtime-authored-workspace-session-fields'
import { dropClosedTerminalTabs } from '../closed-terminal-tab-write-fence'
import { keepWslMoveFrozenSessionsForStore } from '../moving-wsl-projects/wsl-move-session-freeze'
import { registerPersistedPaneKeyAlias } from '../restoring-sessions/pane-alias-normalization'
import {
  normalizeWorkspaceSessionPaneIdentities,
  remapAcknowledgedAgentPaneKeys,
  remapActivityClearedAtPaneKeys,
  remapManuallyUnreadTurnPaneKeys,
  remapSshRemotePtyLeaseLeafIds,
  type WorkspaceSessionPaneIdentityRemap
} from '../restoring-sessions/workspace-pane-normalization'
import { queueRemovedTerminalScrollbackSnapshots } from './terminal-session-cleanup'
import { preserveMissingWorkspaceSessionTerminalBindings } from './workspace-session-terminal-binding-replay'
import {
  getSessionSnapshotOperationsContext,
  type SessionSnapshotOperations
} from './session-snapshot-operations'
import { scheduleSave } from './write-scheduling'
import { orderTerminalRowsByTabGroups } from '../../../shared/workspace-layout/terminal-row-order'

export function setLocalWorkspaceSession(
  owner: SessionSnapshotOperations,
  session: PersistedState['workspaceSession'],
  deferSnapshotFiles = false
): void {
  const context = getSessionSnapshotOperationsContext(owner)
  const prior = context.runtime.state.workspaceSession
  session = keepWslMoveFrozenSessionsForStore(session, prior)
  // Why here and not at the callers: the before-unload stage path writes the renderer's payload
  // straight through, so a per-caller guard leaves the quit write erasing runtime-authored rows.
  session = dropClosedTerminalTabs(preserveRuntimeAuthoredWorkspaceSessionFields(session, prior))
  session = sanitizeWorkspaceSessionTerminalRetirements(session, prior)
  session = pruneWorkspaceSessionBrowserHistory(
    pruneLocalTerminalScrollbackBuffers(session, context.runtime.state.repos)
  )

  // Why (Issue #217): merge existing bindings when the incoming binding is empty, so a stale pre-spawn snapshot can't overwrite the durable PTY binding.
  const normalized = normalizeWorkspaceSessionPaneIdentities(session, prior?.terminalLayoutsByTabId)
  for (const entry of normalized.migrationUnsupportedEntries) {
    setMigrationUnsupportedPty(entry)
  }
  const remappedAcknowledgements = remapAcknowledgedAgentPaneKeys(
    context.runtime.state.ui?.acknowledgedAgentsByPaneKey,
    normalized.leafIdByInputLeafIdByTabId
  )
  const remappedActivityCutoffs = remapActivityClearedAtPaneKeys(
    context.runtime.state.ui?.activityClearedAtByPaneKey,
    normalized.leafIdByInputLeafIdByTabId
  )
  const remappedManualUnread = remapManuallyUnreadTurnPaneKeys(
    context.runtime.state.ui?.manuallyUnreadTurnsByPaneKey,
    normalized.leafIdByInputLeafIdByTabId
  )
  if (
    remappedAcknowledgements.changed ||
    remappedActivityCutoffs.changed ||
    remappedManualUnread.changed
  ) {
    context.runtime.state.ui = {
      ...context.runtime.state.ui,
      ...(remappedAcknowledgements.changed
        ? { acknowledgedAgentsByPaneKey: remappedAcknowledgements.acknowledgements }
        : {}),
      ...(remappedActivityCutoffs.changed
        ? { activityClearedAtByPaneKey: remappedActivityCutoffs.cutoffs }
        : {}),
      ...(remappedManualUnread.changed
        ? { manuallyUnreadTurnsByPaneKey: remappedManualUnread.turns }
        : {})
    }
  }
  for (const entry of normalized.legacyPaneKeyAliasEntries) {
    registerPersistedPaneKeyAlias(entry)
  }
  session = normalized.session
  const remapsByHostId = new Map<ExecutionHostId, WorkspaceSessionPaneIdentityRemap>([
    [LOCAL_EXECUTION_HOST_ID, normalized]
  ])
  const remappedLeases = remapSshRemotePtyLeaseLeafIds(
    context.runtime.state.sshRemotePtyLeases ?? [],
    remapsByHostId,
    new Set(context.sessions.getWorkspaceSessionHostIds())
  )
  if (remappedLeases.changed) {
    context.runtime.state.sshRemotePtyLeases = remappedLeases.leases
  }
  session = preserveMissingWorkspaceSessionTerminalBindings(session, prior, context.bindingRecovery)
  session = pruneLocalTerminalScrollbackBuffers(session, context.runtime.state.repos)
  if (!deferSnapshotFiles) {
    const migratedScrollback = migrateWorkspaceSessionTerminalScrollbackSnapshots(
      session,
      context.runtime.terminalScrollbackSnapshotStorage
    )
    session = migratedScrollback.session
  }
  // Why last: the steps above rebase rows on the stored ones; the groups set the order.
  session = orderTerminalRowsByTabGroups(session)
  context.runtime.state.workspaceSession = session
  queueRemovedTerminalScrollbackSnapshots(context.runtime.pendingScrollbackDeletes, prior, session)
  if (deferSnapshotFiles) {
    enqueueTerminalScrollbackSnapshotWork(owner, session)
  }
  if (
    remappedAcknowledgements.changed ||
    remappedActivityCutoffs.changed ||
    remappedManualUnread.changed
  ) {
    // UI remaps include protected fields, so keep the complete serializer boundary.
    scheduleSave(context.scheduling, undefined, LOCAL_EXECUTION_HOST_ID)
  } else {
    scheduleSave(
      context.scheduling,
      remappedLeases.changed ? ['workspaceSession', 'sshRemotePtyLeases'] : ['workspaceSession'],
      LOCAL_EXECUTION_HOST_ID
    )
  }
}

function enqueueTerminalScrollbackSnapshotWork(
  owner: SessionSnapshotOperations,
  staged: WorkspaceSessionState
): void {
  const context = getSessionSnapshotOperationsContext(owner)
  const previous = context.runtime.pendingSnapshotFileWork ?? Promise.resolve()
  const work = previous
    .then(async () => {
      if (context.runtime.state.workspaceSession !== staged) {
        return
      }
      const migrated = await migrateWorkspaceSessionTerminalScrollbackSnapshotsAsync(
        staged,
        context.runtime.terminalScrollbackSnapshotStorage
      )
      const current = context.runtime.state.workspaceSession
      if (current === staged) {
        context.runtime.state.workspaceSession = migrated
        queueRemovedTerminalScrollbackSnapshots(
          context.runtime.pendingScrollbackDeletes,
          staged,
          migrated
        )
      } else if (current) {
        queueRemovedTerminalScrollbackSnapshots(
          context.runtime.pendingScrollbackDeletes,
          migrated,
          current
        )
      }
    })
    .catch((error) => {
      console.error('[terminal-scrollback] Failed to prepare unload snapshots:', error)
    })
    .finally(() => {
      if (context.runtime.pendingSnapshotFileWork === work) {
        context.runtime.pendingSnapshotFileWork = null
      }
    })
  context.runtime.pendingSnapshotFileWork = work
}
