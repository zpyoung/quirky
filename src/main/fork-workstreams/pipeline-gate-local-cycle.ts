import { createHash } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MemberGateCheckResult } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { HostedReviewInfo } from '../../shared/hosted-review'
import type { StructuredAgentSessionProjectedStatus } from '../../shared/structured-agent-session-projection'
import { runCheckStep, type CycleParams } from './pipeline-gate-checks'
import {
  canonicalWorkspaceId,
  createUlid,
  readGitPorcelainRecords,
  readHeadOid,
  restoreGitMemberWrites,
  writeJsonAtomic
} from './pipeline-gate-git'
import { restoreOverlayFile } from './pipeline-gate-overlay'
import { peerIntentPathFor, type PeerGateIntentRecord } from './pipeline-gate-peer'
import type { RollupAgentRow } from './workstream-rollup-port'

export class MemberGateLease {
  private readonly held = new Set<string>()

  isHeld(workspaceKey: string): boolean {
    return this.held.has(workspaceKey)
  }

  tryAcquire(workspaceKey: string): (() => void) | null {
    if (this.held.has(workspaceKey)) {
      return null
    }
    this.held.add(workspaceKey)
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      this.held.delete(workspaceKey)
    }
  }
}

export type LocalCycleDeps = {
  userDataDir: string
  lease: MemberGateLease
  now: () => Date
  tempRootDir?: string
  readAgentRows: () => readonly RollupAgentRow[] | Promise<readonly RollupAgentRow[]>
  listStructuredSessionStatuses?: (
    workspaceKey: string
  ) =>
    | readonly StructuredAgentSessionProjectedStatus[]
    | Promise<readonly StructuredAgentSessionProjectedStatus[]>
  turnsStartedIn?: (workspaceKey: string) => number
  getHostedReviewForBranch: (args: {
    repoSelector: string
    branch: string
    force?: boolean
  }) => Promise<HostedReviewInfo | null>
}

export async function isMemberBusy(
  deps: Pick<LocalCycleDeps, 'readAgentRows' | 'listStructuredSessionStatuses'>,
  workspaceKey: string
): Promise<boolean> {
  const targetCanonical = canonicalWorkspaceId(workspaceKey)
  const rows = await deps.readAgentRows()
  const busyRow = rows.some(
    (row) =>
      row.workspaceId !== null &&
      canonicalWorkspaceId(row.workspaceId) === targetCanonical &&
      (row.phase === 'working' || row.phase === 'needs-you')
  )
  if (busyRow) {
    return true
  }

  if (deps.listStructuredSessionStatuses) {
    const statuses = await deps.listStructuredSessionStatuses(workspaceKey)
    if (statuses.some((status) => status === 'working' || status === 'attention')) {
      return true
    }
  }
  return false
}

function tempWorktreePath(
  tempRootDir: string | undefined,
  workstreamId: string | null,
  workspaceKey: string
): string {
  const base = tempRootDir ?? join(tmpdir(), 'quirky-pipeline-gates')
  const safeKey = workspaceKey.replace(/[^a-zA-Z0-9_-]/g, '_')
  return join(base, workstreamId ?? 'peer', `${safeKey}-${createUlid()}`)
}

export async function runLocalCycle(
  deps: LocalCycleDeps,
  params: CycleParams
): Promise<MemberGateCheckResult> {
  const release = deps.lease.tryAcquire(params.memberKey)
  if (!release) {
    return {
      memberKey: params.memberKey,
      hostId: params.hostId,
      status: 'member-busy',
      summary: 'Another gate or launch is already running for this member.',
      outputTail: null
    }
  }

  const tempWorktrees =
    params.check === 'fails-at-base-passes-now' && params.workspace.kind === 'git'
      ? [
          {
            memberKey: params.memberKey,
            path: tempWorktreePath(deps.tempRootDir, params.workstreamId, params.memberKey)
          }
        ]
      : []

  const startedAt = deps.now().toISOString()
  const overlayRef: { current: { memberKey: string; path: string } | null } = { current: null }

  const persistIntent = async (
    overlay: { memberKey: string; path: string } | null
  ): Promise<void> => {
    overlayRef.current = overlay
    if (params.persistGateIntent) {
      await params.persistGateIntent({
        startedAt,
        priorStatus: params.priorStatus ?? 'open',
        tempWorktrees,
        overlay
      })
    } else {
      const peerIntent: PeerGateIntentRecord = {
        workspaceKey: params.memberKey,
        memberPath: params.workspace.path,
        startedAt,
        tempWorktrees,
        overlay
      }
      await writeJsonAtomic(peerIntentPathFor(deps.userDataDir, params.memberKey), peerIntent)
    }
  }

  const clearIntent = async (): Promise<void> => {
    await (params.persistGateIntent
      ? params.persistGateIntent(null)
      : rm(peerIntentPathFor(deps.userDataDir, params.memberKey), { force: true })
    ).catch(() => undefined)
  }

  try {
    // Step 2: Persist intent before creating temp worktrees or overlaying files.
    await persistIntent(null)

    // Step 3: Snapshot HEAD, porcelain status, and turn-start count BEFORE idle check.
    const turnsBefore = deps.turnsStartedIn?.(params.memberKey) ?? 0
    const headBefore =
      params.workspace.kind === 'git' ? await readHeadOid(params.workspace.path) : null
    const recordsBefore =
      params.workspace.kind === 'git' ? await readGitPorcelainRecords(params.workspace.path) : []

    // Step 4: Idle check.
    if (await isMemberBusy(deps, params.memberKey)) {
      return {
        memberKey: params.memberKey,
        hostId: params.hostId,
        status: 'member-busy',
        summary: 'Member has an active or attention-waiting agent session.',
        outputTail: null
      }
    }

    // Step 5: Clean check (git members only; folder members skip).
    const ignoredWrittenSet = new Set<string>()
    if (params.workspace.kind === 'git') {
      const expectedShaByPath = new Map(
        params.checkWrittenPaths.map((entry) => [entry.path, entry.sha256])
      )
      let dirty = false
      for (const record of recordsBefore) {
        if (record.xy !== '??') {
          dirty = true
          break
        }
        const expectedSha = expectedShaByPath.get(record.path)
        if (!expectedSha) {
          dirty = true
          break
        }
        try {
          const content = await readFile(join(params.workspace.path, record.path))
          if (createHash('sha256').update(content).digest('hex') === expectedSha) {
            ignoredWrittenSet.add(`${record.path}\0${expectedSha}`)
          } else {
            dirty = true
            break
          }
        } catch {
          dirty = true
          break
        }
      }
      if (dirty) {
        return {
          memberKey: params.memberKey,
          hostId: params.hostId,
          status: 'commit-first',
          summary: 'Commit or clean uncommitted changes before running the gate.',
          outputTail: null
        }
      }
    }

    // Step 6: Run check.
    const checkOutcome = await runCheckStep({
      deps: { getHostedReviewForBranch: deps.getHostedReviewForBranch },
      params,
      tempWorktreePath: tempWorktrees[0]?.path ?? null,
      persistOverlay: (overlay) => persistIntent(overlay)
    })

    // Step 7: Verify (HEAD moved, turn started, or idle check now fails -> member-changed, NO restore).
    const headAfter =
      params.workspace.kind === 'git' ? await readHeadOid(params.workspace.path) : null
    const turnsAfter = deps.turnsStartedIn?.(params.memberKey) ?? 0
    const busyAfter = await isMemberBusy(deps, params.memberKey)

    if (headAfter !== headBefore || turnsAfter > turnsBefore || busyAfter) {
      return {
        memberKey: params.memberKey,
        hostId: params.hostId,
        status: 'check-error',
        reason: 'member-changed',
        summary: 'Member changed while the gate check was running.',
        outputTail: checkOutcome.outputTail
      }
    }

    // Step 8: Restore (ONLY when verify passed).
    let newCheckWrittenPaths: { path: string; sha256: string }[] | undefined
    if (params.workspace.kind === 'git') {
      if (overlayRef.current) {
        try {
          const restored = await restoreOverlayFile(params.workspace.path, overlayRef.current.path)
          if (!restored) {
            return {
              memberKey: params.memberKey,
              hostId: params.hostId,
              status: 'check-error',
              summary:
                'Failed to restore overlaid reproduction test: overlay path could not be resolved safely.',
              outputTail: checkOutcome.outputTail
            }
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return {
            memberKey: params.memberKey,
            hostId: params.hostId,
            status: 'check-error',
            summary: `Failed to restore overlaid reproduction test: ${message}`,
            outputTail: checkOutcome.outputTail
          }
        }
      }
      const restoreResult = await restoreGitMemberWrites({
        userDataDir: deps.userDataDir,
        workstreamId: params.workstreamId,
        memberPath: params.workspace.path,
        headOid: headBefore ?? 'unborn',
        ignoredWrittenSet
      })
      if (!restoreResult.ok) {
        return {
          memberKey: params.memberKey,
          hostId: params.hostId,
          status: 'check-error',
          summary: restoreResult.summary,
          outputTail: checkOutcome.outputTail
        }
      }
      newCheckWrittenPaths = restoreResult.newCheckWrittenPaths
    }

    return {
      ...checkOutcome,
      memberKey: params.memberKey,
      hostId: params.hostId,
      ...(newCheckWrittenPaths && newCheckWrittenPaths.length > 0
        ? { newCheckWrittenPaths }
        : {})
    }
  } finally {
    await clearIntent()
    release()
  }
}
