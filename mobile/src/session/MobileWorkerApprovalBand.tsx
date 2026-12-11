import { useEffect, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import {
  workerApprovalList,
  workerApprovalRespondResult,
  type WorkerApprovalPreview
} from '../../../src/shared/orchestration-worker-approval'
import type { RpcClient } from '../transport/rpc-client'
import { defineRpcOperation, runRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { ConsultRowButton } from './MobileNativeChatConsultRowButton'

const list = defineRpcOperation({
  name: 'orchestration.worker-approval-preview',
  method: 'orchestration.approvalList',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('worker-approvals', workerApprovalList)
})

const respond = defineRpcOperation({
  name: 'orchestration.worker-approval-response',
  method: 'orchestration.approvalRespond',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('worker-approval-response', workerApprovalRespondResult)
})

export function MobileWorkerApprovalBand({
  client,
  sessionId,
  isWorking,
  onError
}: {
  client: RpcClient
  sessionId: string
  isWorking: boolean
  onError: (message: string) => void
}): React.JSX.Element | null {
  const [snapshot, setSnapshot] = useState<{
    client: RpcClient
    sessionId: string
    approvals: WorkerApprovalPreview[]
  }>()
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async () => {
      try {
        const result = await runRpcOperation(
          client,
          list,
          { sessionId },
          { failWhenDisconnected: true }
        )
        if (disposed) {
          return
        }
        setSnapshot({ client, sessionId, approvals: result.approvals })
        if (result.coordinating) {
          timer = setTimeout(() => void refresh(), 1250)
        }
      } catch {
        if (!disposed) {
          setSnapshot(undefined)
        }
      }
    }
    void refresh()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [client, sessionId, isWorking])
  const approvals =
    snapshot?.client === client && snapshot.sessionId === sessionId ? snapshot.approvals : null
  return approvals?.length ? (
    <ScrollView style={styles.band} keyboardShouldPersistTaps="handled">
      {approvals.map((approval) => (
        <MobileWorkerApprovalCard
          key={JSON.stringify([
            sessionId,
            approval.dispatchId,
            approval.consumerGeneration,
            approval.promptId,
            approval.revision
          ])}
          approval={approval}
          client={client}
          sessionId={sessionId}
          onError={onError}
        />
      ))}
    </ScrollView>
  ) : null
}

function MobileWorkerApprovalCard({
  approval,
  client,
  sessionId,
  onError
}: {
  approval: WorkerApprovalPreview
  client: RpcClient
  sessionId: string
  onError: (message: string) => void
}): React.JSX.Element | null {
  useMobileColorScheme()
  const [state, setState] = useState<'idle' | 'sending' | 'answered'>('idle')
  if (state === 'answered') {
    return null
  }
  const answer = async (decision: 'allow' | 'deny') => {
    setState('sending')
    try {
      await runRpcOperation(
        client,
        respond,
        {
          sessionId,
          dispatch: approval.dispatchId,
          consumerGeneration: approval.consumerGeneration,
          prompt: approval.promptId,
          revision: approval.revision,
          decision
        },
        { failWhenDisconnected: true }
      )
      setState('answered')
    } catch (error) {
      setState('idle')
      onError(error instanceof Error ? error.message : 'Could not answer the worker.')
    }
  }
  return (
    <View style={styles.card}>
      <Text style={styles.heading}>Worker permission request</Text>
      <Text style={styles.title}>{approval.title}</Text>
      {approval.detail ? (
        <Text selectable style={styles.detail}>
          {approval.detail}
        </Text>
      ) : null}
      <View style={styles.actions}>
        {approval.canAllow && (
          <ConsultRowButton
            label="Allow once"
            disabled={state === 'sending'}
            onPress={() => void answer('allow')}
          />
        )}
        {approval.canDeny && (
          <ConsultRowButton
            label="Deny"
            disabled={state === 'sending'}
            onPress={() => void answer('deny')}
          />
        )}
      </View>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  band: { maxHeight: 200 },
  card: {
    gap: spacing.xs,
    padding: spacing.sm,
    marginHorizontal: spacing.md,
    marginVertical: spacing.xs,
    backgroundColor: colors.bgPanel,
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: radii.button
  },
  heading: { color: colors.textSecondary, fontSize: typography.metaSize },
  title: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' },
  detail: { color: colors.textPrimary, fontSize: typography.metaSize },
  actions: { flexDirection: 'row', gap: spacing.sm }
}))
