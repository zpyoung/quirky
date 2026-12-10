import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import {
  runtimeTargetEnvironmentId,
  runtimeTargetForOwnerEnvironment
} from '@/runtime/runtime-client-target'
import { onWorkspaceCleanupRunFinished } from '@/lib/workspace-cleanup-run-finished-window-event'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/runtime-rpc-error-code'
import { errorMessage } from '../../../../../shared/error-message'
import {
  hasEnabledWorkspaceCleanupRule,
  type WorkspaceCleanupRules
} from '../../../../../shared/workspace-cleanup-policy'
import type {
  WorkspaceCleanupPreview,
  WorkspaceCleanupReport
} from '../../../../../shared/workspace-cleanup-run'

const EVALUATE_TIMEOUT_MS = 10 * 60 * 1000
const REPORT_TIMEOUT_MS = 30_000

export type WorkspaceCleanupHostReport =
  | { state: 'loading' }
  | { state: 'unsupported' }
  | { state: 'error'; message: string }
  /** `readAt` is when the report was read; relative times are shown as of then. */
  | { state: 'ready'; report: WorkspaceCleanupReport; readAt: number }

/** What the selected host's runner did and would do now; refreshed when it finishes a run. */
export function useWorkspaceCleanupHostActivity(
  owner: RuntimeClientTarget,
  rules: WorkspaceCleanupRules | null
): {
  hostReport: WorkspaceCleanupHostReport
  preview: WorkspaceCleanupPreview | null
  cleaningUp: boolean
  cleanUpNow: () => Promise<void>
  previewRules: (rules: WorkspaceCleanupRules) => Promise<WorkspaceCleanupPreview>
  adoptPreview: (rules: WorkspaceCleanupRules, preview: WorkspaceCleanupPreview) => void
  refreshReport: () => void
} {
  const environmentId = runtimeTargetEnvironmentId(owner)
  const ownerKey = environmentId ?? 'local'
  const rulesKey = rules ? JSON.stringify(rules) : null
  const anyRuleOn = rules ? hasEnabledWorkspaceCleanupRule(rules) : false
  const [reportState, setReportState] = useState<{
    ownerKey: string
    hostReport: WorkspaceCleanupHostReport
  } | null>(null)
  const [previewState, setPreviewState] = useState<{
    ownerKey: string
    rulesKey: string
    revision: number
    preview: WorkspaceCleanupPreview
  } | null>(null)
  const [cleaningUp, setCleaningUp] = useState(false)
  const [revision, setRevision] = useState(0)
  const [reportRevision, setReportRevision] = useState(0)

  useEffect(
    () =>
      onWorkspaceCleanupRunFinished((detail) => {
        if ((detail.environmentId ?? 'local') === ownerKey) {
          setRevision((value) => value + 1)
        }
      }),
    [ownerKey]
  )

  useEffect(() => {
    if (!rulesKey) {
      return
    }
    let current = true
    const target = runtimeTargetForOwnerEnvironment(environmentId)
    void callRuntimeRpc<WorkspaceCleanupReport>(target, 'workspaceCleanup.report', undefined, {
      timeoutMs: REPORT_TIMEOUT_MS
    }).then(
      (report) => {
        if (current) {
          setReportState({ ownerKey, hostReport: { state: 'ready', report, readAt: Date.now() } })
        }
      },
      (error: unknown) => {
        if (current) {
          setReportState({
            ownerKey,
            hostReport: hasRuntimeRpcErrorCode(error, 'method_not_found')
              ? { state: 'unsupported' }
              : { state: 'error', message: errorMessage(error) }
          })
        }
      }
    )
    return () => {
      current = false
    }
  }, [environmentId, ownerKey, rulesKey, revision, reportRevision])

  const previewIsCurrent =
    previewState?.ownerKey === ownerKey &&
    previewState.rulesKey === rulesKey &&
    previewState.revision === revision
  useEffect(() => {
    if (!anyRuleOn || !rulesKey || previewIsCurrent) {
      return
    }
    let current = true
    const target = runtimeTargetForOwnerEnvironment(environmentId)
    void callRuntimeRpc<WorkspaceCleanupPreview>(
      target,
      'workspaceCleanup.preview',
      {},
      { timeoutMs: EVALUATE_TIMEOUT_MS }
    ).then(
      (preview) => {
        if (current) {
          setPreviewState({ ownerKey, rulesKey, revision, preview })
        }
      },
      (error: unknown) => console.warn('[workspace-cleanup] preview failed', error)
    )
    return () => {
      current = false
    }
  }, [anyRuleOn, environmentId, ownerKey, rulesKey, revision, previewIsCurrent])

  const cleanUpNow = useCallback(async () => {
    setCleaningUp(true)
    try {
      await callRuntimeRpc(
        owner,
        'workspaceCleanup.runNow',
        { trigger: 'run-now' },
        { timeoutMs: EVALUATE_TIMEOUT_MS }
      )
    } catch (error) {
      toast.error(
        translate('components.settings.workspaceCleanup.runFailed', "Couldn't run cleanup."),
        { description: errorMessage(error) }
      )
    }
    setCleaningUp(false)
  }, [owner])

  const previewRules = useCallback(
    (nextRules: WorkspaceCleanupRules): Promise<WorkspaceCleanupPreview> =>
      callRuntimeRpc<WorkspaceCleanupPreview>(
        owner,
        'workspaceCleanup.preview',
        { rules: nextRules },
        { timeoutMs: EVALUATE_TIMEOUT_MS }
      ),
    [owner]
  )

  return {
    hostReport: reportState?.ownerKey === ownerKey ? reportState.hostReport : { state: 'loading' },
    preview:
      anyRuleOn && previewState?.ownerKey === ownerKey && previewState.rulesKey === rulesKey
        ? previewState.preview
        : null,
    cleaningUp,
    cleanUpNow,
    previewRules,
    adoptPreview: (savedRules, preview) =>
      setPreviewState({ ownerKey, rulesKey: JSON.stringify(savedRules), revision, preview }),
    refreshReport: () => setReportRevision((value) => value + 1)
  }
}
