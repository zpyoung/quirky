import { useEffect, useState } from 'react'
import { ScrollView, StyleSheet } from 'react-native'
import {
  workerApprovalList,
  workerApprovalRespondResult,
  type WorkerApprovalPreview
} from '../../../src/shared/orchestration-worker-approval'
import type { RpcClient } from '../transport/rpc-client'
import { defineRpcOperation, runRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import { MobileNativeChatPermission } from './MobileNativeChatPermission'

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
          { failWhenDisconnected: true, timeoutMs: 1500 }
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
        <MobileNativeChatPermission
          key={JSON.stringify([
            sessionId,
            approval.dispatchId,
            approval.consumerGeneration,
            approval.promptId,
            approval.revision
          ])}
          permission={{
            title: approval.title,
            description: 'Worker permission request',
            detail: approval.detail,
            options: [
              ...(approval.canAllow ? [{ label: 'Allow once', send: 'allow' }] : []),
              ...(approval.canDeny ? [{ label: 'Deny', send: 'deny' }] : [])
            ]
          }}
          onRespond={async (decision) => {
            if (decision !== 'allow' && decision !== 'deny') {
              return false
            }
            try {
              const result = await runRpcOperation(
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
              return (
                result.dispatchId === approval.dispatchId &&
                result.approvalId === approval.promptId &&
                result.decision === decision
              )
            } catch (error) {
              onError(error instanceof Error ? error.message : 'Could not answer the worker.')
              return false
            }
          }}
        />
      ))}
    </ScrollView>
  ) : null
}

const styles = StyleSheet.create({ band: { maxHeight: 200 } })
