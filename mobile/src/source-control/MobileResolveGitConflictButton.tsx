import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { buildResolveConflictsPrompt } from '../../../src/shared/source-control-conflict-prompts'
import { ConfirmModal } from '../components/ConfirmModal'
import { useOptionalHostProtocolGates } from '../components/host-protocol-gates-context'
import { useMobilePrAiTriage } from '../session/use-mobile-pr-ai-triage'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import type { MobileGitStatusResult } from './mobile-git-status'
import { styles } from './mobile-source-control-styles'

export function MobileResolveGitConflictButton({
  client,
  connState,
  worktreeId,
  repositoryPath,
  status,
  disabled
}: {
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  repositoryPath?: string
  status: MobileGitStatusResult | null
  disabled?: boolean
}) {
  const gates = useOptionalHostProtocolGates()
  const [intent, setIntent] = useState<{ prompt: string; client: RpcClient } | null>(null)
  const triage = useMobilePrAiTriage({
    client,
    connState,
    worktreeId,
    workspaceLabel: repositoryPath ?? null,
    hostCapabilities: gates?.hostCapabilities ?? [],
    hostStatusPending: gates?.statusPending ?? true,
    hostStatusReadable: gates?.statusReadable ?? false
  })
  const conflictFiles =
    status?.entries.filter((entry) => entry.conflictStatus === 'unresolved') ?? []
  if (
    !client ||
    conflictFiles.length === 0 ||
    status?.sourceControlAiEnabled === false ||
    triage.availability !== 'available'
  ) {
    return null
  }
  const notice = triage.noticeFor('resolve-conflicts')
  const launching = triage.isBusy('resolve-conflicts')
  return (
    <View>
      <Pressable
        style={styles.bulkButton}
        accessibilityRole="button"
        disabled={disabled || launching || connState !== 'connected'}
        onPress={() => {
          setIntent({
            client,
            prompt: buildResolveConflictsPrompt({
              conflictOperation: status?.conflictOperation ?? 'unknown',
              entries: conflictFiles,
              worktreePath: repositoryPath ?? null
            })
          })
        }}
      >
        <Text style={styles.bulkButtonText}>
          {launching ? 'Starting agent…' : 'Resolve with AI'}
        </Text>
      </Pressable>
      {notice.error || notice.warning ? (
        <Text accessibilityRole="alert" style={styles.actionErrorText}>
          {notice.error ?? notice.warning}
        </Text>
      ) : null}
      {notice.success ? <Text style={styles.stateText}>{notice.success}</Text> : null}
      {intent?.client === client ? (
        <ConfirmModal
          visible
          title="Resolve conflicts with AI?"
          message="Start an agent in this workspace to review and resolve these conflicts."
          confirmLabel="Start agent"
          onCancel={() => setIntent(null)}
          onConfirm={() => {
            setIntent(null)
            if (!disabled && connState === 'connected') {
              void triage.launch('resolve-conflicts', () => intent.prompt)
            }
          }}
        />
      ) : null}
    </View>
  )
}
