import React, { useCallback, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import type { QuirkyHookScriptKind } from '@/lib/quirky-hook-trust'
import { translate } from '@/i18n/i18n'

type ScriptKind = QuirkyHookScriptKind

const SCRIPT_KIND_LABEL: Record<ScriptKind, string> = {
  setup: 'setup script',
  archive: 'archive script',
  issueCommand: 'issue command',
  vmRecipe: 'VM recipe'
}

const SCRIPT_KIND_TRIGGER: Record<ScriptKind, string> = {
  setup: 'when this workspace is created',
  archive: 'when this workspace is removed',
  issueCommand: 'when this workspace launches with a linked issue',
  vmRecipe: 'before provisioning a VM'
}

/** Copy for a created workspace whose branch has different setup commands than the ones approved. */
function getCreatedBranchCopy(repoName: string): {
  title: string
  description: string
  heading: string
} {
  return {
    title: translate(
      'worktree.setupTrust.branchDiffersTitle',
      "This workspace's branch has different setup commands"
    ),
    description: translate(
      'worktree.setupTrust.branchDiffersBody',
      "The workspace was created, but its setup didn't run: its branch's quirky.yaml differs from what you approved. Run these for this workspace only if you trust {{repo}}.",
      { repo: repoName }
    ),
    heading: translate('worktree.setupTrust.branchSetupScript', "Branch's setup script")
  }
}

const QuirkyYamlTrustDialog = React.memo(function QuirkyYamlTrustDialog() {
  const activeModal = useAppStore((s) => s.activeModal)
  const modalData = useAppStore((s) => s.modalData)
  const closeModal = useAppStore((s) => s.closeModal)
  const markQuirkyHookScriptConfirmed = useAppStore((s) => s.markQuirkyHookScriptConfirmed)
  const markQuirkyHookRepoAlwaysTrusted = useAppStore((s) => s.markQuirkyHookRepoAlwaysTrusted)

  const isOpen = activeModal === 'confirm-quirky-yaml-hooks'
  const localFolderArchive = modalData.localFolderArchive === true
  const automationSetup = modalData.automationSetup === true
  const reviewOnly = modalData.reviewOnly === true
  const allowRepoWide = modalData.allowRepoWide === true && !localFolderArchive
  const [alwaysTrustState, setAlwaysTrustState] = useState(() => ({
    isOpen,
    value: false
  }))

  // Why: never show a stale "always trust" choice on a new hook prompt.
  // Resetting during render avoids one paint with the old decision checked.
  if (alwaysTrustState.isOpen !== isOpen) {
    setAlwaysTrustState({ isOpen, value: false })
  }
  const alwaysTrust = alwaysTrustState.isOpen === isOpen ? alwaysTrustState.value : false
  const setAlwaysTrust = (value: boolean): void => {
    setAlwaysTrustState({ isOpen, value })
  }

  const repoId = typeof modalData.repoId === 'string' ? modalData.repoId : ''
  const repoName = typeof modalData.repoName === 'string' ? modalData.repoName : 'this repository'
  const scriptKind: ScriptKind =
    modalData.scriptKind === 'archive'
      ? 'archive'
      : modalData.scriptKind === 'issueCommand'
        ? 'issueCommand'
        : modalData.scriptKind === 'vmRecipe'
          ? 'vmRecipe'
          : 'setup'
  const scriptContent = typeof modalData.scriptContent === 'string' ? modalData.scriptContent : ''
  const contentHash = typeof modalData.contentHash === 'string' ? modalData.contentHash : ''
  const previouslyApproved = modalData.previouslyApproved === true
  const isCreatedBranchReview = modalData.createdBranchReview === true
  const createdBranchCopy = isCreatedBranchReview ? getCreatedBranchCopy(repoName) : null
  const sharedFolder = typeof modalData.sharedFolder === 'string' ? modalData.sharedFolder : null
  const onResolve =
    typeof modalData.onResolve === 'function'
      ? (modalData.onResolve as (decision: 'run' | 'skip') => void)
      : null

  const resolveAndClose = useCallback(
    (decision: 'run' | 'skip') => {
      if (decision === 'run' && repoId) {
        if (alwaysTrust && allowRepoWide) {
          markQuirkyHookRepoAlwaysTrusted(repoId)
        } else if (contentHash && !isCreatedBranchReview && !automationSetup) {
          // Branch-scoped approvals must not replace the primary checkout's own approval.
          markQuirkyHookScriptConfirmed(repoId, scriptKind, contentHash)
        }
      }
      onResolve?.(decision)
      closeModal()
    },
    [
      allowRepoWide,
      alwaysTrust,
      automationSetup,
      closeModal,
      contentHash,
      isCreatedBranchReview,
      markQuirkyHookRepoAlwaysTrusted,
      markQuirkyHookScriptConfirmed,
      onResolve,
      repoId,
      scriptKind
    ]
  )

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) {
        resolveAndClose('skip')
      }
    },
    [resolveAndClose]
  )

  const defaultTitle = previouslyApproved
    ? translate(
        'auto.components.sidebar.QuirkyYamlTrustDialog.02b0ede5ad',
        "{{value0}}'s {{value1}} changed — run the new version?",
        { value0: repoName, value1: SCRIPT_KIND_LABEL[scriptKind] }
      )
    : translate(
        'auto.components.sidebar.QuirkyYamlTrustDialog.e4a51dc4b3',
        'Run {{value0}} from {{value1}}?',
        { value0: SCRIPT_KIND_LABEL[scriptKind], value1: repoName }
      )

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent surface="security" className="max-w-md sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="text-sm">
            {createdBranchCopy ? createdBranchCopy.title : defaultTitle}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {createdBranchCopy ? (
              createdBranchCopy.description
            ) : localFolderArchive ? (
              translate(
                'sidebar.groupScripts.archiveConfirmation',
                'This script runs in a shared folder. Removing the workspace does not delete the folder.'
              )
            ) : reviewOnly ? (
              translate(
                'sidebar.hookApproval.reviewDescription',
                'Approval lets these commands run on future workspace actions. Nothing runs now.'
              )
            ) : previouslyApproved ? (
              <>
                <code>
                  {translate(
                    'auto.components.sidebar.QuirkyYamlTrustDialog.79afc6772b',
                    'quirky.yaml'
                  )}
                </code>{' '}
                {translate(
                  'auto.components.sidebar.QuirkyYamlTrustDialog.c55beddbf8',
                  'changed since you last approved. Re-review before it runs'
                )}{' '}
                {SCRIPT_KIND_TRIGGER[scriptKind]}.
              </>
            ) : (
              <>
                {translate(
                  'auto.components.sidebar.QuirkyYamlTrustDialog.aa3ffb33fb',
                  "This repository's"
                )}{' '}
                <code>
                  {translate(
                    'auto.components.sidebar.QuirkyYamlTrustDialog.79afc6772b',
                    'quirky.yaml'
                  )}
                </code>{' '}
                {translate(
                  'auto.components.sidebar.QuirkyYamlTrustDialog.831f2cd9f0',
                  'runs on your machine'
                )}{' '}
                {SCRIPT_KIND_TRIGGER[scriptKind]}
                {translate(
                  'auto.components.sidebar.QuirkyYamlTrustDialog.bf800b7e04',
                  '. Only run if you trust'
                )}{' '}
                {repoName}.
              </>
            )}
            {sharedFolder && (
              <>
                {' '}
                {translate(
                  'auto.components.sidebar.QuirkyYamlTrustDialog.sharedArchiveFolder',
                  'This script runs in the folder shared by all workspaces for this project:'
                )}{' '}
                <code className="break-all">{sharedFolder}</code>
              </>
            )}
          </DialogDescription>
        </DialogHeader>

        {scriptContent && (
          <div className="rounded-md border border-border/70 bg-muted/35 px-3 py-2">
            <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {createdBranchCopy
                ? createdBranchCopy.heading
                : previouslyApproved
                  ? translate(
                      'auto.components.sidebar.QuirkyYamlTrustDialog.9e52effffd',
                      'New {{value0}} script',
                      { value0: scriptKind }
                    )
                  : translate(
                      'auto.components.sidebar.QuirkyYamlTrustDialog.95bf974a1a',
                      '{{value0}} script',
                      { value0: scriptKind }
                    )}
            </div>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-foreground scrollbar-sleek">
              {scriptContent}
            </pre>
          </div>
        )}

        {allowRepoWide ? (
          <label
            className={`flex cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2 transition-colors ${
              alwaysTrust
                ? 'border-primary/60 bg-primary/5'
                : 'border-border/70 bg-muted/25 hover:border-border hover:bg-muted/40'
            }`}
          >
            <input
              type="checkbox"
              className="h-4 w-4 accent-primary"
              checked={alwaysTrust}
              onChange={(event) => setAlwaysTrust(event.target.checked)}
            />
            <span className="text-xs font-medium text-foreground">
              {translate(
                'sidebar.hookApproval.futureVersions',
                'Trust future versions of quirky.yaml in {{repo}}',
                { repo: repoName }
              )}
            </span>
          </label>
        ) : null}

        <DialogFooter>
          <Button variant="ghost" onClick={() => resolveAndClose('skip')}>
            {reviewOnly
              ? translate('sidebar.setupImport.cancel', 'Cancel')
              : translate('auto.components.sidebar.QuirkyYamlTrustDialog.43b7bec4cd', "Don't run")}
          </Button>
          <Button onClick={() => resolveAndClose('run')}>
            {reviewOnly
              ? translate('sidebar.hookApproval.approve', 'Approve')
              : translate('auto.components.sidebar.QuirkyYamlTrustDialog.f3e2b868fb', 'Run hooks')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})

export default QuirkyYamlTrustDialog
