import { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { FileText, Workflow } from 'lucide-react-native'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host'
import type { WorkspaceKey } from '../../../src/shared/folder-workspace-types'
import { useRouteHandoff } from '../navigation/route-handoff'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import {
  getWorktreeStatus,
  workspaceKeyOfRow,
  type Worktree
} from '../worktree/workspace-list-sections'
import { WorktreeCatalogSnapshotClient } from '../worktree/worktree-catalog-snapshot-client'
import { WorkstreamStatusGlyph, type WorkstreamPhase } from './WorkstreamListSection'
import { findWorkstreamOfWorkspace, useWorkstreams, workstreamSessionHref } from './use-workstreams'

const MEMBER_STATUS_REFRESH_MS = 10_000

function phaseOfRow(row: Worktree | undefined): WorkstreamPhase {
  switch (row ? getWorktreeStatus(row) : 'inactive') {
    case 'permission':
      return 'needs-you'
    case 'working':
      return 'working'
    case 'done':
      return 'done'
    default:
      return 'idle'
  }
}

/** The host's workspace rows, for the live status each member chip draws. */
function useCatalogRows(
  client: RpcClient | null,
  hostId: string,
  enabled: boolean
): readonly Worktree[] {
  const [rows, setRows] = useState<readonly Worktree[]>([])
  const snapshotRef = useRef(new WorktreeCatalogSnapshotClient())
  useEffect(() => {
    if (!client || !enabled) {
      return
    }
    let stopped = false
    const refresh = async () => {
      const fetched = await snapshotRef.current.fetch(client, hostId).catch(() => null)
      if (stopped || fetched?.kind !== 'response') {
        return
      }
      const admitted = snapshotRef.current.admit(fetched.pending)
      if (admitted) {
        setRows(admitted)
      }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), MEMBER_STATUS_REFRESH_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [client, hostId, enabled])
  return rows
}

type Chip = {
  key: string
  label: string
  phase: WorkstreamPhase
  orchestrator: boolean
  href: string
  current: boolean
}

/**
 * Orchestrator, members and docs of the workstream this session belongs to, drawn above the
 * session. Nothing for a workspace that is in no workstream, or on a host without them.
 */
export function WorkstreamMemberStrip({
  client,
  connState,
  hostCapabilities,
  hostId,
  worktreeId
}: {
  client: RpcClient | null
  connState: ConnectionState
  hostCapabilities: readonly string[]
  hostId: string
  worktreeId: string
}) {
  const router = useRouteHandoff()
  const executionHostId = useWorkspaceExecutionHost() ?? LOCAL_EXECUTION_HOST_ID
  const workstreams = useWorkstreams({ client, connState, hostCapabilities })
  const entry = findWorkstreamOfWorkspace(workstreams, worktreeId, executionHostId)
  const rows = useCatalogRows(client, hostId, entry !== null)

  const chips = useMemo((): Chip[] => {
    if (!entry) {
      return []
    }
    const rowByKey = new Map(rows.map((row) => [workspaceKeyOfRow(row.worktreeId), row]))
    const currentKey = workspaceKeyOfRow(worktreeId)
    const { summary, members } = entry
    const toChip = (
      claim: { hostId: string; workspaceKey: WorkspaceKey },
      fallbackLabel: string,
      orchestrator: boolean
    ): Chip => {
      const row = rowByKey.get(claim.workspaceKey)
      const name = row?.displayName || fallbackLabel
      return {
        key: `${claim.hostId}:${claim.workspaceKey}`,
        label: orchestrator ? 'orchestrator' : name,
        phase: orchestrator ? 'idle' : phaseOfRow(row),
        orchestrator,
        href: workstreamSessionHref({
          hostId,
          workspaceKey: claim.workspaceKey,
          executionHostId: claim.hostId,
          name
        }),
        current: claim.hostId === executionHostId && claim.workspaceKey === currentKey
      }
    }
    return [
      toChip(summary.home, summary.name, true),
      ...members.map((member) =>
        toChip(member, member.branch ?? member.workspaceKey.replace(/^[a-z]+:/, ''), false)
      )
    ]
  }, [entry, rows, worktreeId, hostId, executionHostId])

  if (!entry) {
    return null
  }
  const docsHref = `/h/${encodeURIComponent(hostId)}/workstream-docs/${encodeURIComponent(entry.summary.id)}?name=${encodeURIComponent(entry.summary.name)}`

  return (
    <View style={styles.strip}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chips}
      >
        {chips.map((chip) => (
          <Pressable
            key={chip.key}
            accessibilityRole="button"
            accessibilityLabel={`Open ${chip.label}`}
            style={[styles.chip, chip.current && styles.chipCurrent]}
            onPress={() => {
              if (!chip.current) {
                router.push(chip.href)
              }
            }}
          >
            {chip.orchestrator ? (
              <Workflow size={14} color={colors.accent} />
            ) : (
              <WorkstreamStatusGlyph phase={chip.phase} size={14} />
            )}
            <Text style={styles.chipLabel} numberOfLines={1}>
              {chip.label}
            </Text>
          </Pressable>
        ))}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open workstream docs"
          style={styles.chip}
          onPress={() => router.push(docsHref)}
        >
          <FileText size={14} color={colors.textSecondary} />
          <Text style={styles.chipLabel}>docs</Text>
        </Pressable>
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  strip: {
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
    backgroundColor: colors.bgBase
  },
  chips: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    maxWidth: 180,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radii.composer,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  chipCurrent: {
    borderColor: colors.accent
  },
  chipLabel: {
    fontSize: typography.metaSize,
    color: colors.textPrimary
  }
})
