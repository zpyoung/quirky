import {
  useCallback,
  useRef,
  type Dispatch,
  useState,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import type { RouteHandoff } from '../navigation/route-handoff'
import type { RpcClient } from '../transport/rpc-client'
import { isRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import { triggerError, triggerSuccess } from '../platform/haptics'
import { useMobileCommitMessageGeneration } from './use-mobile-commit-message-generation'
import { useMobileSourceControlCommitRunners } from './use-mobile-source-control-commit-runners'
import { useMobileSourceControlActionSheetRunners } from './use-mobile-source-control-action-sheet-runners'
import { useMobileCreatePrRunner } from './use-mobile-create-pr-runner'
import { useMobileStageAllRunner } from './use-mobile-stage-all-runner'
import type { RuntimeGitLocalBranches } from '../../../src/shared/runtime-types'
import type { GitScmHead, GitScmReply } from '../../../src/shared/git-graph-types'
import type { MobileGitStatusResult } from './mobile-git-status'
import type { LoadStatusOptions } from './mobile-source-control-screen-state'
import type {
  MobileCommitFailureRecovery,
  RecordMobileCommitFailure
} from './mobile-commit-failure-recovery'
import {
  readMobilePausedOperation,
  runMobilePausedOperation,
  type MobilePausedAction
} from './mobile-paused-operation'
import type { GitPausedOperation } from '../../../src/shared/git-paused-operation'

type GitStep = { method: string; params?: Record<string, unknown> }
type SendGitRequest = <T>(method: string, params?: Record<string, unknown>) => Promise<T>

const BRANCH_HOST_UPDATE_REQUIRED = 'Update the workspace host to switch branches safely.'

type Params = {
  client: RpcClient | null
  hostId: string
  worktreeId: string
  status: MobileGitStatusResult | null
  branchLabel: string
  commitMessage: string
  stagedEntries: MobileCommitFailureRecovery['stagedEntries']
  generatingMessage: boolean
  stageablePaths: string[]
  unstageablePaths: string[]
  router: RouteHandoff
  sendGitRequest: SendGitRequest
  sendCommitRequest: (message: string) => Promise<unknown>
  runGitSyncSteps: () => Promise<void>
  loadStatus: (options?: LoadStatusOptions) => Promise<boolean>
  mountedRef: MutableRefObject<boolean>
  busyActionRef: MutableRefObject<string | null>
  setBusyAction: (next: string | null) => void
  setActionError: (next: string | null) => void
  setCommitMessage: Dispatch<SetStateAction<string>>
  setGeneratingMessage: (next: boolean) => void
  setShowActionSheet: (next: boolean) => void
  setLocalBranches: (next: RuntimeGitLocalBranches | null) => void
  setShowBranchPicker: (next: boolean) => void
  setCreatedPrUrl: (next: string | null) => void
  setCreatedPrWarning: (next: string | null) => void
  recordCommitFailure: RecordMobileCommitFailure
  // Hub override: switch to the History segment instead of pushing the route.
  onOpenHistory?: () => void
}

// All git workflow + action-sheet runners for the source-control panel. Split
// out of the state hook to keep each file under the line limit; behavior is
// unchanged from the original inline definitions.
export function useMobileSourceControlRunners(params: Params) {
  const {
    client,
    hostId,
    worktreeId,
    status,
    branchLabel,
    commitMessage,
    stagedEntries,
    generatingMessage,
    stageablePaths,
    unstageablePaths,
    router,
    sendGitRequest,
    sendCommitRequest,
    runGitSyncSteps,
    loadStatus,
    mountedRef,
    busyActionRef,
    setBusyAction,
    setActionError,
    setCommitMessage,
    setGeneratingMessage,
    setShowActionSheet,
    setLocalBranches,
    setShowBranchPicker,
    setCreatedPrUrl,
    setCreatedPrWarning,
    recordCommitFailure,
    onOpenHistory
  } = params
  const branchPicker = useRef<{ hostId: string; worktreeId: string; head?: GitScmHead } | null>(
    null
  )

  const runGitWorkflow = useCallback(
    async (
      actionId: string,
      runner: () => Promise<void>,
      options?: { clearCommitMessage?: boolean }
    ) => {
      if (busyActionRef.current) {
        return false
      }
      busyActionRef.current = actionId
      setBusyAction(actionId)
      setActionError(null)
      recordCommitFailure(null)
      try {
        await runner()
        if (options?.clearCommitMessage) {
          setCommitMessage((current) => (current === commitMessage ? '' : current))
        }
        if (!mountedRef.current) {
          return false
        }
        triggerSuccess()
        await loadStatus({ preserveReadyOnFailure: true, force: true })
        return true
      } catch (err) {
        if (!mountedRef.current) {
          return false
        }
        triggerError()
        setActionError(err instanceof Error ? err.message : 'Source control action failed')
        // The host may have run it, so the status on screen may be out of date.
        if (isRpcDeliveryUnknown(err)) {
          await loadStatus({
            preserveReadyOnFailure: true,
            clearActionErrorOnSuccess: false,
            force: true
          })
        }
        return false
      } finally {
        if (busyActionRef.current === actionId) {
          busyActionRef.current = null
          if (mountedRef.current) {
            setBusyAction(null)
          }
        }
      }
    },
    [
      busyActionRef,
      commitMessage,
      loadStatus,
      mountedRef,
      recordCommitFailure,
      setActionError,
      setBusyAction,
      setCommitMessage
    ]
  )

  const runGitAction = useCallback(
    async (actionId: string, method: string, p: Record<string, unknown>) => {
      return await runGitWorkflow(actionId, async () => {
        await sendGitRequest<unknown>(method, p)
      })
    },
    [runGitWorkflow, sendGitRequest]
  )

  const runGitSequence = useCallback(
    async (actionId: string, steps: GitStep[], options?: { clearCommitMessage?: boolean }) => {
      return await runGitWorkflow(
        actionId,
        async () => {
          for (const step of steps) {
            await sendGitRequest<unknown>(step.method, step.params)
          }
        },
        options
      )
    },
    [runGitWorkflow, sendGitRequest]
  )

  const runGitSync = useCallback(
    async (actionId: string) => await runGitWorkflow(actionId, runGitSyncSteps),
    [runGitSyncSteps, runGitWorkflow]
  )

  const stageAll = useMobileStageAllRunner({
    status,
    stageablePaths,
    runGitWorkflow,
    sendGitRequest
  })

  const unstageAll = useCallback(async () => {
    if (unstageablePaths.length === 0) {
      return
    }
    await runGitAction('unstage-all', 'git.bulkUnstage', { filePaths: unstageablePaths })
  }, [runGitAction, unstageablePaths])

  const { generateCommitMessage, cancelGenerateCommitMessage } = useMobileCommitMessageGeneration({
    client,
    worktreeId,
    generatingMessage,
    mountedRef,
    busyActionRef,
    setGeneratingMessage,
    setCommitMessage,
    setActionError
  })

  const { commit, runCommitSequence, runCommitSyncSequence } = useMobileSourceControlCommitRunners({
    commitMessage,
    stagedEntries,
    sendGitRequest,
    sendCommitRequest,
    cancelGenerateCommitMessage,
    runGitSyncSteps,
    runGitWorkflow,
    loadStatus,
    mountedRef,
    busyActionRef,
    setBusyAction,
    setActionError,
    setCommitMessage,
    recordCommitFailure
  })

  const createPr = useMobileCreatePrRunner({
    client,
    worktreeId,
    status,
    branchLabel,
    commitMessage,
    stagedEntries,
    mountedRef,
    runGitWorkflow,
    loadStatus,
    cancelGenerateCommitMessage,
    setActionError,
    setCommitMessage,
    setShowActionSheet,
    setCreatedPrUrl,
    setCreatedPrWarning,
    recordCommitFailure
  })

  const openBranchPicker = useCallback(() => {
    setShowActionSheet(false)
    setActionError(null)
    setLocalBranches(null)
    setShowBranchPicker(true)
    const snapshot: { hostId: string; worktreeId: string; head?: GitScmHead } = {
      hostId,
      worktreeId
    }
    branchPicker.current = snapshot
    if (client) {
      void sendGitRequest<Extract<GitScmReply, { kind: 'branches' }>>('git.scm', {
        target: { worktree: `id:${worktreeId}` },
        command: { kind: 'branches' }
      })
        .then((result) => {
          if (mountedRef.current && branchPicker.current === snapshot) {
            if (!result.head) {
              setShowBranchPicker(false)
              setActionError(BRANCH_HOST_UPDATE_REQUIRED)
              return
            }
            snapshot.head = result.head
            setLocalBranches({ current: result.current, branches: result.local })
          }
        })
        .catch((error: unknown) => {
          if (!mountedRef.current || branchPicker.current !== snapshot) {
            return
          }
          setShowBranchPicker(false)
          setActionError(
            error &&
              typeof error === 'object' &&
              'code' in error &&
              error.code === 'method_not_found'
              ? BRANCH_HOST_UPDATE_REQUIRED
              : error instanceof Error
                ? error.message
                : 'Could not load branches.'
          )
        })
    }
  }, [
    client,
    hostId,
    mountedRef,
    sendGitRequest,
    setActionError,
    setLocalBranches,
    setShowActionSheet,
    setShowBranchPicker,
    worktreeId
  ])

  const openHistory = useCallback(() => {
    setShowActionSheet(false)
    // Inside the hub, History is a segment — switch to it rather than pushing a
    // route. Fallback pushes the hub with `tab=history` (not the redirecting
    // /history route) so deep links land in one hop.
    if (onOpenHistory) {
      onOpenHistory()
      return
    }
    if (hostId && worktreeId) {
      router.push({
        pathname: '/h/[hostId]/source-control/[worktreeId]',
        params: {
          hostId,
          worktreeId,
          tab: 'history'
        }
      } as Parameters<typeof router.push>[0])
    }
  }, [hostId, onOpenHistory, router, setShowActionSheet, worktreeId])

  // Switch to a local branch, then reload status.
  const checkoutBranch = useCallback(
    async (branch: string) => {
      setShowBranchPicker(false)
      await runGitWorkflow('checkout', async () => {
        const snapshot = branchPicker.current
        if (snapshot?.hostId !== hostId || snapshot.worktreeId !== worktreeId || !snapshot.head) {
          throw new Error(BRANCH_HOST_UPDATE_REQUIRED)
        }
        try {
          await sendGitRequest('git.switchLocalBranch', { branch, expectedHead: snapshot.head })
        } catch (error) {
          if (
            error &&
            typeof error === 'object' &&
            'code' in error &&
            error.code === 'method_not_found'
          ) {
            throw new Error(BRANCH_HOST_UPDATE_REQUIRED)
          }
          throw error
        }
      })
    },
    [hostId, runGitWorkflow, sendGitRequest, setShowBranchPicker, worktreeId]
  )

  const actionSheetRunners = useMobileSourceControlActionSheetRunners({
    client,
    worktreeId,
    sendGitRequest,
    runGitWorkflow,
    runGitSequence,
    runGitSync,
    commit,
    runCommitSequence,
    runCommitSyncSequence,
    setShowActionSheet
  })

  const [abortIntent, setAbortIntent] = useState<{
    client: RpcClient
    operation: GitPausedOperation
  } | null>(null)
  const readPausedReceipt = useCallback(
    () => readMobilePausedOperation(sendGitRequest, status),
    [sendGitRequest, status]
  )
  const abortConflictOperation = useCallback(
    async (kind: string) => {
      if (!client || busyActionRef.current) {
        return
      }
      try {
        const operation = await readPausedReceipt()
        if (mountedRef.current && operation?.kind === kind) {
          setAbortIntent({ client, operation })
        }
      } catch (error) {
        if (mountedRef.current) {
          setActionError(
            error instanceof Error ? error.message : 'Could not read the paused operation.'
          )
        }
      }
    },
    [busyActionRef, client, mountedRef, readPausedReceipt, setActionError]
  )

  const runPausedOperation = useCallback(
    (request: MobilePausedAction) =>
      runGitWorkflow(
        request.action === 'continue'
          ? 'continue-operation'
          : request.action === 'abort'
            ? `abort-${request.operation.kind}`
            : `resolve:${request.path}`,
        () => runMobilePausedOperation(sendGitRequest, status, request)
      ),
    [runGitWorkflow, sendGitRequest, status]
  )

  const pendingAbort = abortIntent?.client === client ? abortIntent.operation : null
  const finishAbortConfirmation = (confirmed: boolean) => {
    setAbortIntent(null)
    if (confirmed && pendingAbort) {
      void runPausedOperation({ action: 'abort', operation: pendingAbort })
    }
  }

  return {
    runGitAction,
    stageAll,
    unstageAll,
    commit,
    generateCommitMessage,
    cancelGenerateCommitMessage,
    createPr,
    openBranchPicker,
    openHistory,
    checkoutBranch,
    abortConflictOperation,
    pendingAbort,
    finishAbortConfirmation,
    readPausedReceipt,
    runPausedOperation,
    ...actionSheetRunners
  }
}
