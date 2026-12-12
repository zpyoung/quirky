import { useEffect, useState } from 'react'
import { ActivityIndicator, ScrollView, Text, View } from 'react-native'
import { z } from 'zod'
import { parseWorkspaceKey, worktreeWorkspaceKey } from '../../../src/shared/workspace-scope'
import { ActionSheetModal } from '../components/ActionSheetModal'
import { defineRpcOperation, runRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { RpcClient } from '../transport/rpc-client'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { MobileNativeChatChipDetail } from './use-mobile-native-chat-chip-openers'

const issueDetailRead = defineRpcOperation({
  name: 'mobile.native-chat-chip.issue-detail',
  method: 'issues.get',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'issues.get',
    z.looseObject({
      issue: z.looseObject({
        id: z.string(),
        title: z.string().optional(),
        description: z.string().optional(),
        status: z.string().optional(),
        priority: z.string().optional(),
        kind: z.string().optional(),
        labels: z.array(z.looseObject({ name: z.string() })).optional(),
        location: z
          .looseObject({ path: z.string(), line: z.number().optional() })
          .nullable()
          .optional()
      })
    })
  )
})

type IssueDetailIssue = {
  id: string
  title?: string
  description?: string
  status?: string
  priority?: string
  kind?: string
  labels?: { name: string }[]
  location?: { path: string; line?: number } | null
}

/**
 * The verified issue or pull request a prose chip opened, in the session's existing
 * sheet. Issues are read back from the owning host by the verified id, in this
 * workspace's context, and only an answer naming that id is shown; a host without
 * `issues.get` (or any failure) shows an unavailable note instead of a guess.
 * Pull requests render the exact item the host verified for that number — never the
 * worktree's branch PR. Mounted only while a detail is open, keyed by its scope, so a
 * host or workspace change remounts it and a late answer for the old scope is dropped.
 */
export function MobileNativeChatChipDetail({
  detail,
  client,
  worktreeId,
  onClose
}: {
  detail: MobileNativeChatChipDetail
  client: RpcClient | null
  worktreeId: string
  onClose: () => void
}): React.JSX.Element {
  useMobileColorScheme()
  const title = detail.kind === 'issue' ? detail.id : `PR #${detail.number}`
  const sheetTitle = title
  const subtitle = detail.kind === 'pr' ? detail.item.item.title : 'Quirky issue'
  return (
    <ActionSheetModal
      visible
      title={sheetTitle}
      message={subtitle}
      actions={[{ label: 'Close', onPress: onClose }]}
      onClose={onClose}
    >
      <ScrollView style={styles.scroll} accessibilityLabel={`${sheetTitle} detail`}>
        {detail.kind === 'issue' ? (
          <IssueDetailBody id={detail.id} client={client} worktreeId={worktreeId} />
        ) : (
          <PrDetailBody detail={detail} />
        )}
      </ScrollView>
    </ActionSheetModal>
  )
}

function IssueDetailBody({
  id,
  client,
  worktreeId
}: {
  id: string
  client: RpcClient | null
  worktreeId: string
}) {
  const [issue, setIssue] = useState<IssueDetailIssue | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let cancelled = false
    setIssue(null)
    setFailed(false)
    if (!client) {
      setFailed(true)
      return
    }
    const workspace = parseWorkspaceKey(worktreeId) ? worktreeId : worktreeWorkspaceKey(worktreeId)
    void runRpcOperation(client, issueDetailRead, { id, target: { workspace } }).then(
      (result) => {
        if (cancelled) {
          return
        }
        if (result.issue.id.toUpperCase() === id.toUpperCase()) {
          setIssue(result.issue)
        } else {
          setFailed(true)
        }
      },
      () => {
        if (!cancelled) {
          setFailed(true)
        }
      }
    )
    return () => {
      cancelled = true
    }
  }, [client, id, worktreeId])

  if (failed) {
    return (
      <Text style={styles.body} accessibilityRole="alert">
        {`This host could not show ${id}. Open it on the host to see its details.`}
      </Text>
    )
  }
  if (!issue) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator size="small" color={colors.textSecondary} />
        <Text style={styles.body}>{`Loading ${id}…`}</Text>
      </View>
    )
  }
  const meta = [
    issue.status,
    issue.priority && issue.priority !== 'none' ? issue.priority : null,
    issue.kind
  ]
    .filter(Boolean)
    .join(' · ')
  const labels = issue.labels?.map((label) => label.name).filter(Boolean) ?? []
  return (
    <View style={styles.section}>
      {issue.title ? <Text style={styles.heading}>{issue.title}</Text> : null}
      {meta ? <Text style={styles.meta}>{meta}</Text> : null}
      {labels.length > 0 ? (
        <Text style={styles.meta}>{labels.map((l) => `#${l}`).join(' ')}</Text>
      ) : null}
      {issue.location ? (
        <Text style={styles.meta}>
          {issue.location.line
            ? `${issue.location.path}:${issue.location.line}`
            : issue.location.path}
        </Text>
      ) : null}
      {issue.description ? (
        <Text style={styles.body} selectable>
          {issue.description}
        </Text>
      ) : null}
    </View>
  )
}

function PrDetailBody({ detail }: { detail: Extract<MobileNativeChatChipDetail, { kind: 'pr' }> }) {
  const { item, body } = detail.item
  const meta = [
    item.state,
    item.author ? `by ${item.author}` : null,
    item.branchName && item.baseRefName ? `${item.branchName} → ${item.baseRefName}` : null
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <View style={styles.section}>
      <Text style={styles.heading}>{item.title}</Text>
      {meta ? <Text style={styles.meta}>{meta}</Text> : null}
      {item.labels.length > 0 ? (
        <Text style={styles.meta}>{item.labels.map((label) => `#${label}`).join(' ')}</Text>
      ) : null}
      {body ? (
        <Text style={styles.body} selectable>
          {body}
        </Text>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  scroll: { maxHeight: 360 },
  section: { gap: spacing.xs, paddingVertical: spacing.xs },
  heading: { fontSize: typography.bodySize, fontWeight: '700', color: colors.textPrimary },
  meta: { fontSize: typography.metaSize, color: colors.textSecondary },
  body: {
    fontSize: typography.bodySize,
    color: colors.textPrimary,
    marginTop: spacing.xs
  },
  loading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm }
}))
