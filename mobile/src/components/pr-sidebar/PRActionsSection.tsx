import { useCallback, useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { GitMerge, Link2Off } from 'lucide-react-native'
import { colors } from '../../theme/mobile-theme'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import type { GitHubPRMergeMethod, PRInfo } from '../../../../src/shared/github/pull-request-types'
import type { RpcClient } from '../../transport/rpc-client'
import type { MobilePrActions } from '../../session/use-mobile-pr-actions'
import { unlinkMobilePr } from '../../source-control/mobile-pr-link'
import { ConfirmContent } from '../ConfirmModal'
import { BottomDrawer } from '../BottomDrawer'
import { useOptionalHostProtocolGates } from '../host-protocol-gates-context'
import {
  GITHUB_PR_DRAFT_RUNTIME_CAPABILITY,
  MERGE_EXPECTED_HEAD_RUNTIME_CAPABILITY
} from '../../../../src/shared/source-control-runtime-capabilities'
import { normalizePRHeadSha } from '../../../../src/shared/github/pull-request-head-sha'
import { resolveGitHubPRMergeMethods } from '../../../../src/shared/github/pull-request-merge-methods'
import { githubPrRequestParams } from '../../session/github-pr-repo-slug'
import { mobilePrMergeBlockers } from './mobile-pr-merge-gates'
import { reviewToMergeFirst } from '../../../../src/shared/review-merge-dependency'
import { canShowGitHubPRAutoMergeControl } from '../../../../src/shared/github/pull-request-auto-merge-availability'
import { resolvePrActionAvailability } from './pr-actions-state'
import { prActionsStyles as styles } from './pr-actions-styles'

type Props = {
  pr: PRInfo
  actions: MobilePrActions
  client: RpcClient | null
  worktreeId: string
  // Refetch after unlinking so the view returns to the create/link empty state.
  onUnlinked: () => void
}

type Confirm =
  // The confirm keeps the head it opened on, so a push read while it is up is not merged unseen.
  | { kind: 'merge'; method: GitHubPRMergeMethod; headSha: string }
  | { kind: 'draft'; draft: boolean }
  | { kind: 'state'; state: 'open' | 'closed' }

// Merge primary; Close/Reopen + Unlink share one secondary row. No section title —
// button labels are self-explanatory and a header wasted a full row on mobile.
export function PRActionsSection({ pr, actions, client, worktreeId, onUnlinked }: Props) {
  useMobileColorScheme()
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [unlinking, setUnlinking] = useState(false)
  const [changingDraft, setChangingDraft] = useState(false)
  const capabilities = useOptionalHostProtocolGates()?.hostCapabilities
  const canFenceMerge = capabilities?.includes(MERGE_EXPECTED_HEAD_RUNTIME_CAPABILITY) === true
  const canChangeDraft = capabilities?.includes(GITHUB_PR_DRAFT_RUNTIME_CAPABILITY) === true
  // Local unlink errors — unlink is not routed through the actions engine.
  const [unlinkError, setUnlinkError] = useState<string | null>(null)

  const { defaultMethod: effectiveMethod, methods } = resolveGitHubPRMergeMethods(
    pr.mergeMethodSettings
  )
  const allowedMethods = methods.filter(
    ({ method }) => pr.mergeMethodSettings?.allowedMethods[method] !== false
  )
  const headSha = normalizePRHeadSha(pr.headSha)
  const blockers = mobilePrMergeBlockers(pr)
  const mergeDisabled =
    !canFenceMerge || !headSha || blockers.length > 0 || allowedMethods.length === 0
  const state = actions.resolveState(pr.state)
  const autoMerge = actions.resolveAutoMerge(pr.autoMergeEnabled ?? false)
  const avail = resolvePrActionAvailability(state)
  const mergeBusy = actions.isBusy({ kind: 'merge' })
  const autoMergeBusy = actions.isBusy({ kind: 'autoMerge' })
  const stateBusy = actions.isBusy({ kind: 'state' })
  const unlinkBusy = unlinking || mergeBusy || autoMergeBusy || stateBusy
  const showAutoMerge =
    avail.canAutoMerge &&
    canShowGitHubPRAutoMergeControl({
      ...pr,
      autoMergeEnabled: autoMerge || pr.autoMergeEnabled === true
    })
  const showSecondary = avail.canClose || avail.canReopen || avail.canUnlink
  const actionError = unlinkError ?? actions.error

  const unlink = useCallback(async (): Promise<void> => {
    if (!client || unlinking) {
      return
    }
    setUnlinking(true)
    setUnlinkError(null)
    try {
      const outcome = await unlinkMobilePr(client, worktreeId)
      if (outcome.ok) {
        onUnlinked()
      } else {
        setUnlinkError(outcome.error)
      }
    } catch (err) {
      setUnlinkError(err instanceof Error ? err.message : 'Failed to unlink pull request.')
    } finally {
      setUnlinking(false)
    }
  }, [client, onUnlinked, unlinking, worktreeId])

  const confirmCopy = (): { title: string; message: string; confirmLabel: string } => {
    if (confirm?.kind === 'merge') {
      return {
        title: 'Merge pull request?',
        message: `This will merge #${pr.number} into its base branch.`,
        confirmLabel: 'Merge'
      }
    }
    if (confirm?.kind === 'draft') {
      return confirm.draft
        ? {
            title: 'Convert to draft?',
            message: `#${pr.number} will no longer be ready for review.`,
            confirmLabel: 'Convert to draft'
          }
        : {
            title: 'Mark ready for review?',
            message: `Reviewers can start reviewing #${pr.number}.`,
            confirmLabel: 'Mark ready'
          }
    }
    if (confirm?.kind === 'state' && confirm.state === 'closed') {
      return {
        title: 'Close pull request?',
        message: `#${pr.number} will be closed without merging.`,
        confirmLabel: 'Close'
      }
    }
    return {
      title: 'Reopen pull request?',
      message: `#${pr.number} will be reopened.`,
      confirmLabel: 'Reopen'
    }
  }

  const runConfirmed = async (): Promise<void> => {
    if (!confirm) {
      return
    }
    // Engine errors take over the shared error line after this; drop unlink text.
    setUnlinkError(null)
    if (confirm.kind === 'merge') {
      if (
        mergeDisabled ||
        headSha !== confirm.headSha ||
        !allowedMethods.some(({ method }) => method === confirm.method)
      ) {
        setUnlinkError('The pull request changed. Review the current state before merging.')
        return
      }
      actions.merge(confirm.method, confirm.headSha)
    } else if (confirm.kind === 'draft') {
      if (!client || !canChangeDraft || changingDraft) {
        return
      }
      setChangingDraft(true)
      try {
        const reply = await client.sendRequest(
          'github.markPRReadyForReview',
          githubPrRequestParams(
            'github.markPRReadyForReview',
            worktreeId,
            { prNumber: pr.number, draft: confirm.draft },
            { prRepo: pr.prRepo }
          )
        )
        if (!reply.ok) {
          throw new Error(reply.error?.message ?? 'Could not update the draft state.')
        }
        const result = reply.result
        if (
          typeof result !== 'object' ||
          result === null ||
          !('ok' in result) ||
          result.ok !== true
        ) {
          throw new Error(
            typeof result === 'object' &&
              result !== null &&
              'error' in result &&
              typeof result.error === 'string'
              ? result.error
              : 'Could not update the draft state.'
          )
        }
        onUnlinked()
      } catch (error) {
        setUnlinkError(error instanceof Error ? error.message : 'Could not update the draft state.')
      } finally {
        setChangingDraft(false)
      }
    } else {
      actions.updateState(confirm.state)
    }
  }

  const copy = confirmCopy()

  return (
    <View style={styles.actionsBlock}>
      {avail.canMerge
        ? blockers.map((blocker) => (
            <Text key={blocker} style={styles.toggleLabel}>
              {blocker}
            </Text>
          ))
        : null}
      {avail.canMerge && !canFenceMerge ? (
        <Text style={styles.toggleLabel}>Update the workspace host to merge safely.</Text>
      ) : null}
      {avail.canMerge && canFenceMerge && !headSha ? (
        <Text style={styles.toggleLabel}>
          Refresh to load the pull request head before merging.
        </Text>
      ) : null}
      {canChangeDraft && (state === 'draft' || state === 'open') ? (
        <Pressable
          style={styles.actionButton}
          accessibilityRole="button"
          disabled={changingDraft || mergeBusy || stateBusy}
          onPress={() => setConfirm({ kind: 'draft', draft: state === 'open' })}
        >
          <Text style={styles.actionButtonText}>
            {state === 'draft' ? 'Mark ready for review' : 'Convert to draft'}
          </Text>
        </Pressable>
      ) : null}
      {avail.canMerge ? (
        <Pressable
          style={[
            styles.actionButton,
            styles.actionButtonMerge,
            (mergeBusy || mergeDisabled) && styles.actionButtonDisabled
          ]}
          onPress={() => {
            setUnlinkError(null)
            if (headSha && !mergeDisabled) {
              setConfirm({ kind: 'merge', method: effectiveMethod, headSha })
            }
          }}
          disabled={mergeBusy || mergeDisabled}
          accessibilityRole="button"
          accessibilityLabel="Merge pull request"
        >
          {mergeBusy ? (
            <ActivityIndicator color={colors.onMergeGreen} />
          ) : (
            <GitMerge size={16} color={colors.onMergeGreen} strokeWidth={2.2} />
          )}
          <Text style={[styles.actionButtonText, styles.actionButtonTextMerge]}>
            Merge pull request
          </Text>
        </Pressable>
      ) : null}

      {showAutoMerge ? (
        <View style={styles.toggleRow}>
          <Text style={styles.toggleLabel}>Auto-merge when ready</Text>
          <Pressable
            style={[styles.togglePill, autoMerge && styles.togglePillOn]}
            onPress={() => {
              setUnlinkError(null)
              actions.setAutoMerge(!autoMerge, effectiveMethod, autoMerge ? undefined : headSha)
            }}
            disabled={
              autoMergeBusy ||
              (!autoMerge && (!canFenceMerge || !headSha || reviewToMergeFirst(pr) !== null))
            }
            accessibilityRole="switch"
            accessibilityState={{ checked: autoMerge }}
            accessibilityLabel="Toggle auto-merge"
          >
            {autoMergeBusy ? (
              <ActivityIndicator color={colors.textSecondary} />
            ) : (
              <Text style={[styles.togglePillText, autoMerge && styles.togglePillTextOn]}>
                {autoMerge ? 'On' : 'Off'}
              </Text>
            )}
          </Pressable>
        </View>
      ) : null}

      {showSecondary ? (
        <View style={styles.secondaryRow}>
          {avail.canClose || avail.canReopen ? (
            <Pressable
              style={[
                styles.actionButton,
                styles.secondaryButton,
                stateBusy && styles.actionButtonDisabled
              ]}
              onPress={() => {
                setUnlinkError(null)
                setConfirm({ kind: 'state', state: avail.canClose ? 'closed' : 'open' })
              }}
              disabled={stateBusy}
              accessibilityRole="button"
              accessibilityLabel={avail.canClose ? 'Close pull request' : 'Reopen pull request'}
            >
              {stateBusy ? <ActivityIndicator color={colors.textSecondary} /> : null}
              <Text
                style={[
                  styles.actionButtonText,
                  avail.canClose && styles.actionButtonDestructiveText
                ]}
              >
                {avail.canClose ? 'Close' : 'Reopen'}
              </Text>
            </Pressable>
          ) : null}
          {avail.canUnlink ? (
            <Pressable
              style={[
                styles.actionButton,
                styles.secondaryButton,
                unlinkBusy && styles.actionButtonDisabled
              ]}
              onPress={() => void unlink()}
              disabled={unlinkBusy}
              accessibilityRole="button"
              accessibilityLabel="Unlink pull request"
            >
              {unlinking ? (
                <ActivityIndicator color={colors.textSecondary} />
              ) : (
                <Link2Off size={16} color={colors.textSecondary} strokeWidth={2.2} />
              )}
              <Text style={styles.actionButtonText}>Unlink</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {actionError ? <Text style={styles.actionError}>{actionError}</Text> : null}

      <BottomDrawer visible={confirm !== null} onClose={() => setConfirm(null)}>
        {confirm?.kind === 'merge' && allowedMethods.length > 1 ? (
          <View>
            {allowedMethods.map(({ method, label }) => (
              <Pressable
                key={method}
                style={styles.actionButton}
                accessibilityRole="radio"
                accessibilityState={{ checked: confirm.method === method }}
                onPress={() => setConfirm({ ...confirm, method })}
              >
                <Text style={styles.actionButtonText}>
                  {confirm.method === method ? '✓ ' : ''}
                  {label}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <ConfirmContent
          {...copy}
          destructive={confirm?.kind === 'state' && confirm.state === 'closed'}
          onConfirm={() => void runConfirmed()}
          onCancel={() => setConfirm(null)}
        />
      </BottomDrawer>
    </View>
  )
}
