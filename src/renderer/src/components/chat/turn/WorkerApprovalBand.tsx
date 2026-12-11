import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useStructuredAgentSessionHostCapability } from '@/runtime/structured-agent-session-host-capability'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { ORCHESTRATION_WORKER_APPROVAL_LIST_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration-runtime-capabilities'
import {
  workerApprovalList,
  workerApprovalRespondResult,
  type WorkerApprovalPreview
} from '../../../../../shared/orchestration-worker-approval'
import { ChatApprovalCard } from './AskRow'

const NO_APPROVALS: readonly WorkerApprovalPreview[] = []

export function WorkerApprovalBand({
  sessionId,
  target,
  isWorking
}: {
  sessionId: string
  target: RuntimeClientTarget
  isWorking: boolean
}): React.JSX.Element | null {
  const served = useStructuredAgentSessionHostCapability(
    target,
    ORCHESTRATION_WORKER_APPROVAL_LIST_RUNTIME_CAPABILITY
  )
  const environmentId = target.kind === 'environment' ? target.environmentId : undefined
  const scope = JSON.stringify([environmentId, sessionId])
  const [snapshot, setSnapshot] = useState<{
    scope: string
    approvals: readonly WorkerApprovalPreview[]
  }>()

  useEffect(() => {
    if (!served) {
      return
    }
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let expiry: ReturnType<typeof setTimeout> | undefined
    const refresh = async (): Promise<void> => {
      try {
        const host: RuntimeClientTarget = environmentId
          ? { kind: 'environment', environmentId }
          : { kind: 'local' }
        const { approvals, coordinating } = workerApprovalList.parse(
          await callRuntimeRpc<unknown>(
            host,
            'orchestration.approvalList',
            { sessionId },
            { signal: abort.signal, timeoutMs: 1500 }
          )
        )
        if (!abort.signal.aborted) {
          clearTimeout(expiry)
          setSnapshot({ scope, approvals })
          if (approvals.length > 0) {
            expiry = setTimeout(() => setSnapshot(undefined), 2750)
          }
          if (coordinating) {
            timer = setTimeout(() => void refresh(), 1250)
          }
        }
      } catch {
        if (!abort.signal.aborted) {
          clearTimeout(expiry)
          setSnapshot(undefined)
        }
      }
    }
    void refresh()
    return () => {
      abort.abort()
      clearTimeout(timer)
      clearTimeout(expiry)
    }
  }, [served, sessionId, environmentId, scope, isWorking])

  const answer = useCallback(
    async (approval: WorkerApprovalPreview, decision: 'allow' | 'deny') => {
      const host: RuntimeClientTarget = environmentId
        ? { kind: 'environment', environmentId }
        : { kind: 'local' }
      const result = workerApprovalRespondResult.parse(
        await callRuntimeRpc<unknown>(host, 'orchestration.approvalRespond', {
          sessionId,
          dispatch: approval.dispatchId,
          prompt: approval.promptId,
          revision: approval.revision,
          consumerGeneration: approval.consumerGeneration,
          decision
        })
      )
      if (
        result.dispatchId !== approval.dispatchId ||
        result.approvalId !== approval.promptId ||
        result.decision !== decision
      ) {
        throw new Error(
          translate('components.chat.workerApproval.answerFailed', 'Could not answer the worker.')
        )
      }
    },
    [environmentId, sessionId]
  )

  const approvals = served && snapshot?.scope === scope ? snapshot.approvals : NO_APPROVALS
  return approvals.length > 0 ? (
    <div
      className="scrollbar-sleek mx-auto flex max-h-64 w-full max-w-(--chat-content-max-width) shrink-0 flex-col gap-2 overflow-y-auto px-3 pt-2 sm:px-4"
      data-worker-approvals
    >
      {approvals.map((approval) => (
        <WorkerApprovalCard
          key={JSON.stringify([
            scope,
            approval.dispatchId,
            approval.consumerGeneration,
            approval.promptId,
            approval.revision
          ])}
          approval={approval}
          answer={answer}
        />
      ))}
    </div>
  ) : null
}

function WorkerApprovalCard({
  approval,
  answer
}: {
  approval: WorkerApprovalPreview
  answer: (approval: WorkerApprovalPreview, decision: 'allow' | 'deny') => Promise<void>
}): React.JSX.Element | null {
  const inFlight = useRef(false)
  const [state, setState] = useState<'idle' | 'sending' | 'answered'>('idle')
  if (state === 'answered') {
    return null
  }
  const submit = async (decision: 'allow' | 'deny') => {
    if (inFlight.current) {
      return
    }
    inFlight.current = true
    setState('sending')
    try {
      await answer(approval, decision)
      setState('answered')
    } catch (error) {
      setState('idle')
      toast.error(
        error instanceof Error
          ? error.message
          : translate('components.chat.workerApproval.answerFailed', 'Could not answer the worker.')
      )
    } finally {
      inFlight.current = false
    }
  }
  return (
    <ChatApprovalCard
      body={{
        title: approval.title,
        detail: approval.detail ?? null,
        options: [
          ...(approval.canAllow
            ? [
                {
                  id: 'allow',
                  label: translate('components.chat.workerApproval.allowOnce', 'Allow once')
                }
              ]
            : []),
          ...(approval.canDeny
            ? [{ id: 'deny', label: translate('components.chat.workerApproval.deny', 'Deny') }]
            : [])
        ]
      }}
      heading={translate('components.chat.workerApproval.heading', 'Worker permission request')}
      fallback={
        approval.canAllow
          ? undefined
          : translate(
              'components.chat.workerApproval.answerAtSource',
              'Open the worker to review the full request.'
            )
      }
      submitting={state === 'sending'}
      onChoose={(option) => {
        if (option === 'allow' || option === 'deny') {
          void submit(option)
        }
      }}
    />
  )
}
