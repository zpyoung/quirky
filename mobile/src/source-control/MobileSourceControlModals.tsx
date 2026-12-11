import { useEffect, useState } from 'react'
import { z } from 'zod'
import { ActionSheetModal, type ActionSheetAction } from '../components/ActionSheetModal'
import { ConfirmModal } from '../components/ConfirmModal'
import { PickerModal } from '../components/PickerModal'
import { openMobilePrUrl } from '../components/mobile-pr-url'
import { MobileBranchDiffPreviewDrawer } from './MobileBranchDiffPreviewDrawer'
import type { MobileSourceControlState } from './use-mobile-source-control-state'
import { useOptionalHostProtocolGates } from '../components/host-protocol-gates-context'
import { FIRST_WORK_BRANCH_NAME_RUNTIME_CAPABILITY } from '../../../src/shared/source-control-runtime-capabilities'
import type { FirstWorkBranchNameResult } from '../../../src/shared/branch-name-from-work'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

const firstWorkBranchName = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'worktree.first-work-branch-name',
    method: 'worktree.firstWorkBranchName',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'first-work-branch-name',
      z.object({
        available: z.boolean(),
        renamed: z.boolean(),
        retry: z.boolean().optional()
      })
    )
  })
)

type Props = {
  state: MobileSourceControlState
  actionSheetActions: ActionSheetAction[]
  worktreeId: string
}

export function MobileSourceControlModals({ state, actionSheetActions, worktreeId }: Props) {
  const {
    branchDiffPreview,
    setBranchDiffPreview,
    showActionSheet,
    setShowActionSheet,
    discardTarget,
    pendingAbort,
    finishAbortConfirmation,
    setDiscardTarget,
    showBranchPicker,
    setShowBranchPicker,
    localBranches,
    createdPrUrl,
    setCreatedPrUrl,
    createdPrWarning,
    setCreatedPrWarning,
    branchLabel,
    checkoutBranch,
    runGitAction
  } = state
  const { client, connState, status, loadStatus } = state
  const branch = status?.branch
  const supported = useOptionalHostProtocolGates()?.hostCapabilities?.includes(
    FIRST_WORK_BRANCH_NAME_RUNTIME_CAPABILITY
  )
  const [naming, setNaming] = useState<FirstWorkBranchNameResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [namingError, setNamingError] = useState('')
  useEffect(() => {
    setNaming(null)
    setNamingError('')
    if (!showActionSheet || !supported || !client || connState !== 'connected' || !branch) {
      return
    }
    let current = true
    void firstWorkBranchName
      .request(client, { worktree: `id:${worktreeId}`, branch, action: 'available' })
      .then((reply) => {
        if (current) {
          setNaming(firstWorkBranchName.interpret(reply))
        }
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [showActionSheet, supported, client, connState, worktreeId, branch])
  const rename = async () => {
    if (!client || !branch || !naming?.available || busy) {
      return
    }
    setBusy(true)
    setNamingError('')
    try {
      const reply = await firstWorkBranchName.request(
        client,
        {
          worktree: `id:${worktreeId}`,
          branch,
          action: naming.retry ? 'retry' : 'regenerate'
        },
        { timeoutMs: 90_000 }
      )
      const result = firstWorkBranchName.interpret(reply)
      if (!result.renamed) {
        setNamingError('The branch could not be renamed. Check the current branch and try again.')
        return
      }
      setShowActionSheet(false)
      await loadStatus()
    } catch {
      setNamingError('The branch could not be renamed.')
    } finally {
      setBusy(false)
    }
  }
  const namingAction: ActionSheetAction | null = naming?.available
    ? {
        label: naming.retry ? 'Retry rename' : 'Try another branch name',
        loading: busy,
        skipAutoClose: true,
        onPress: () => void rename()
      }
    : null

  return (
    <>
      <MobileBranchDiffPreviewDrawer
        branchDiffPreview={branchDiffPreview}
        onClose={() => setBranchDiffPreview(null)}
      />

      <ActionSheetModal
        visible={showActionSheet}
        title="Source Control"
        message={namingError || branchLabel}
        actions={namingAction ? [...actionSheetActions, namingAction] : actionSheetActions}
        onClose={() => setShowActionSheet(false)}
      />

      {pendingAbort ? (
        <ConfirmModal
          visible
          title={`Abort ${pendingAbort.kind}?`}
          message="This discards changes made while resolving this operation."
          confirmLabel="Abort"
          destructive
          onConfirm={() => finishAbortConfirmation(true)}
          onCancel={() => finishAbortConfirmation(false)}
        />
      ) : null}

      <ConfirmModal
        visible={discardTarget !== null}
        title="Discard Change"
        message={
          discardTarget
            ? `Discard changes to "${discardTarget.path}"? This cannot be undone.`
            : undefined
        }
        confirmLabel="Discard"
        destructive
        onConfirm={() => {
          if (discardTarget) {
            void runGitAction(`discard:${discardTarget.path}`, 'git.discard', {
              filePath: discardTarget.path
            })
          }
          // Modal visibility is derived from discardTarget — clear it so it dismisses.
          setDiscardTarget(null)
        }}
        onCancel={() => setDiscardTarget(null)}
      />

      <PickerModal
        visible={showBranchPicker}
        title="Switch Branch"
        options={(localBranches?.branches ?? []).map((b) => ({
          value: b,
          label: b,
          subtitle: b === localBranches?.current ? 'current' : undefined
        }))}
        selected={localBranches?.current ?? ''}
        onSelect={(branch) => {
          if (branch !== localBranches?.current) {
            void checkoutBranch(branch)
          } else {
            setShowBranchPicker(false)
          }
        }}
        onClose={() => setShowBranchPicker(false)}
      />

      <ConfirmModal
        visible={createdPrUrl !== null}
        title="Pull Request Created"
        message={
          createdPrWarning
            ? `Open it in your browser?\n\n${createdPrWarning}`
            : 'Open it in your browser?'
        }
        confirmLabel="Open"
        onConfirm={() => {
          if (createdPrUrl) {
            openMobilePrUrl(createdPrUrl)
          }
          setCreatedPrUrl(null)
          setCreatedPrWarning(null)
        }}
        onCancel={() => {
          setCreatedPrUrl(null)
          setCreatedPrWarning(null)
        }}
      />
    </>
  )
}
