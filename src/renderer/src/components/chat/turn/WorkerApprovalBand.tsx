import { useCallback, useEffect, useId, useState } from 'react'
import { ShieldQuestion } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { SecuritySurface } from '@/components/ui/security-surface'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useStructuredAgentSessionHostCapability } from '@/runtime/structured-agent-session-host-capability'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { ORCHESTRATION_WORKER_APPROVAL_LIST_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration-runtime-capabilities'
import type {
  WorkerApprovalList,
  WorkerApprovalPreview
} from '../../../../../shared/orchestration-worker-approval'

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
    const refresh = async (): Promise<void> => {
      try {
        const host: RuntimeClientTarget = environmentId
          ? { kind: 'environment', environmentId }
          : { kind: 'local' }
        const { approvals, coordinating } = await callRuntimeRpc<WorkerApprovalList>(
          host,
          'orchestration.approvalList',
          { sessionId },
          { signal: abort.signal }
        )
        if (!abort.signal.aborted) {
          setSnapshot({ scope, approvals })
          if (coordinating) {
            timer = setTimeout(() => void refresh(), 1250)
          }
        }
      } catch {
        if (!abort.signal.aborted) {
          setSnapshot(undefined)
        }
      }
    }
    void refresh()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [served, sessionId, environmentId, scope, isWorking])

  const answer = useCallback(
    async (approval: WorkerApprovalPreview, decision: 'allow' | 'deny') => {
      const host: RuntimeClientTarget = environmentId
        ? { kind: 'environment', environmentId }
        : { kind: 'local' }
      await callRuntimeRpc(host, 'orchestration.approvalRespond', {
        sessionId,
        dispatch: approval.dispatchId,
        prompt: approval.promptId,
        revision: approval.revision,
        consumerGeneration: approval.consumerGeneration,
        decision
      })
    },
    [environmentId, sessionId]
  )

  const approvals = served && snapshot?.scope === scope ? snapshot.approvals : NO_APPROVALS
  return approvals.length > 0 ? (
    <div
      className="scrollbar-sleek flex max-h-64 flex-col gap-2 overflow-auto px-4"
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
  const title = useId()
  const [state, setState] = useState<'idle' | 'sending' | 'answered'>('idle')
  if (state === 'answered') {
    return null
  }
  const submit = async (decision: 'allow' | 'deny') => {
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
    }
  }
  return (
    <SecuritySurface>
      <Card
        role="group"
        aria-labelledby={title}
        aria-busy={state === 'sending'}
        className="min-w-0 gap-2 border-primary px-3 py-2"
      >
        <div className="flex items-start gap-2">
          <ShieldQuestion aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">
              {translate('components.chat.workerApproval.heading', 'Worker permission request')}
            </p>
            <h3 id={title} className="text-sm font-semibold [overflow-wrap:anywhere]">
              {approval.title}
            </h3>
          </div>
        </div>
        {approval.detail && (
          <pre className="scrollbar-sleek max-h-36 overflow-auto rounded-md bg-muted px-2 py-1 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
            {approval.detail}
          </pre>
        )}
        <div className="flex flex-wrap gap-2">
          {approval.canAllow && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={state === 'sending'}
              onClick={() => void submit('allow')}
            >
              {translate('components.chat.workerApproval.allowOnce', 'Allow once')}
            </Button>
          )}
          {approval.canDeny && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={state === 'sending'}
              onClick={() => void submit('deny')}
            >
              {translate('components.chat.workerApproval.deny', 'Deny')}
            </Button>
          )}
        </div>
      </Card>
    </SecuritySurface>
  )
}
