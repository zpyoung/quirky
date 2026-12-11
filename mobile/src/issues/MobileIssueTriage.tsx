import { useCallback, useEffect, useRef, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { ISSUE_CANCEL_REASONS, ISSUE_PRIORITIES } from '../../../src/shared/issues/issue-types'
import type { IssueUpdateInput } from '../../../src/shared/rpc-contract/issues-params'
import { colors } from '../theme/mobile-theme'
import { ActionSheetModal } from '../components/ActionSheetModal'
import { LoadingSpinner } from '../components/LoadingSpinner'
import { MobileLoadErrorState } from '../components/MobileLoadErrorState'
import { MobileMarkdown } from '../components/MobileMarkdown'
import { PickerModal } from '../components/PickerModal'
import { TextInputModal } from '../components/TextInputModal'
import type { RpcClient } from '../transport/rpc-client'
import { runRpcOperation } from '../transport/rpc-operation'
import { MobileIssueButton } from './MobileIssueButton'
import {
  mobileIssueRelate,
  mobileIssueTriage,
  mobileIssueTriageSeen,
  mobileIssueUndo,
  mobileIssueUpdate,
  type MobileIssue
} from './mobile-issues-operations'
import {
  issueCancelReasonLabels,
  issuePriorityLabels,
  issueStatusLabels,
  issueStyles as styles
} from './mobile-issues-styles'
import { useMobileIssuesQuery } from './use-mobile-issues-query'

const CANCEL_REASONS = ISSUE_CANCEL_REASONS.map((value) => ({
  value,
  label: issueCancelReasonLabels[value]
}))
const PRIORITIES = ISSUE_PRIORITIES.map((value) => ({ value, label: issuePriorityLabels[value] }))

type PendingChoice = { kind: 'cancel' | 'priority' | 'duplicate'; issue: MobileIssue }

export function MobileIssueTriage({
  client,
  project,
  revision,
  refresh,
  onOpen,
  connected
}: {
  client: RpcClient
  project: string
  revision: number
  refresh: () => void
  onOpen: (issueId: string) => void
  connected: boolean
}) {
  const [choice, setChoice] = useState<PendingChoice | null>(null)
  const [pending, setPending] = useState(false)
  const disabled = pending || !connected
  const [actionError, setActionError] = useState('')
  const read = useCallback(
    () => runRpcOperation(client, mobileIssueTriage, { target: { project } }),
    [client, project]
  )
  const { value: triage, error, retry } = useMobileIssuesQuery(read, revision)
  const seen = useRef(false)
  useEffect(() => {
    return () => {
      if (seen.current && client.getState() === 'connected') {
        void runRpcOperation(client, mobileIssueTriageSeen, { target: { project } }).catch(
          () => undefined
        )
      }
      seen.current = false
    }
  }, [client, project])
  useEffect(() => {
    if (triage) {
      seen.current = true
    }
  }, [triage])

  async function mutate(action: () => Promise<unknown>) {
    if (disabled) {
      return
    }
    setPending(true)
    setActionError('')
    try {
      await action()
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPending(false)
      setChoice(null)
      refresh()
    }
  }
  function update(
    issue: MobileIssue,
    changes: Pick<IssueUpdateInput, 'status' | 'cancelReason' | 'keep' | 'priority'>
  ) {
    void mutate(() =>
      runRpcOperation(client, mobileIssueUpdate, {
        id: issue.id,
        target: { project },
        ifRevision: issue.revision,
        ...changes
      })
    )
  }
  if (error) {
    return <MobileLoadErrorState message={error} onRetry={retry} />
  }
  if (!triage) {
    return <LoadingSpinner size={22} color={colors.textMuted} />
  }
  return (
    <ScrollView
      style={styles.fill}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {actionError ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {actionError}
        </Text>
      ) : null}
      {triage.items.length === 0 ? (
        <Text style={styles.empty}>Triage is clear.</Text>
      ) : (
        <Text style={styles.section}>Needs a decision · {triage.items.length}</Text>
      )}
      {triage.items.map(({ issue, stale, duplicateHint }) => (
        <View key={issue.id} style={styles.card}>
          <Text style={styles.title} onPress={() => onOpen(issue.id)} accessibilityRole="button">
            {issue.title}
          </Text>
          <Text style={styles.meta}>
            {issue.id} · {issuePriorityLabels[issue.priority]}
            {stale ? ' · Stale' : ''}
          </Text>
          <MobileMarkdown content={issue.description} />
          {duplicateHint.map((match) => (
            <Text
              key={match.id}
              style={styles.meta}
              accessibilityRole="button"
              onPress={() => onOpen(match.id)}
            >
              Similar: {match.id} · {match.title}
            </Text>
          ))}
          <View style={styles.actions}>
            {stale ? (
              <MobileIssueButton
                label="Keep in Backlog"
                primary
                disabled={disabled}
                onPress={() => update(issue, { keep: true })}
              />
            ) : (
              <MobileIssueButton
                label="Accept to Backlog"
                primary
                disabled={disabled}
                onPress={() => update(issue, { status: 'backlog' })}
              />
            )}
            <MobileIssueButton
              label="Move to Todo"
              disabled={disabled}
              onPress={() => update(issue, { status: 'todo' })}
            />
            <MobileIssueButton
              label="Priority"
              disabled={disabled}
              onPress={() => setChoice({ kind: 'priority', issue })}
            />
            <MobileIssueButton
              label="Duplicate…"
              disabled={disabled}
              onPress={() => setChoice({ kind: 'duplicate', issue })}
            />
            <MobileIssueButton
              label="Cancel issue…"
              disabled={disabled}
              onPress={() => setChoice({ kind: 'cancel', issue })}
            />
          </View>
        </View>
      ))}
      {triage.changedByAgents.length ? <Text style={styles.section}>Changed by agents</Text> : null}
      {triage.changedByAgents.map(({ issue, activity }) => (
        <View key={activity.id} style={styles.card}>
          <Text style={styles.title} onPress={() => onOpen(issue.id)} accessibilityRole="button">
            {issue.id} · {issue.title}
          </Text>
          <Text style={styles.meta}>
            {activity.actor.tool ?? 'Agent'} →{' '}
            {issueStatusLabels[activity.to?.status ?? issue.status]}
          </Text>
          <MobileIssueButton
            label="Undo"
            disabled={disabled}
            onPress={() =>
              void mutate(() =>
                runRpcOperation(client, mobileIssueUndo, { activityId: activity.id })
              )
            }
          />
        </View>
      ))}
      {choice?.kind === 'cancel' ? (
        <ActionSheetModal
          visible
          title="Why cancel this issue?"
          actions={CANCEL_REASONS.map(({ value, label }) => ({
            label,
            destructive: true,
            disabled,
            onPress: () => update(choice.issue, { status: 'canceled', cancelReason: value })
          }))}
          onClose={() => setChoice(null)}
        />
      ) : null}
      {choice?.kind === 'priority' ? (
        <PickerModal
          visible
          title="Issue priority"
          options={PRIORITIES}
          selected={choice.issue.priority}
          onSelect={(priority) => update(choice.issue, { priority })}
          onClose={() => setChoice(null)}
        />
      ) : null}
      {choice?.kind === 'duplicate' ? (
        <TextInputModal
          visible
          title="Mark as duplicate"
          placeholder="Original issue ID"
          submitLabel="Mark duplicate"
          submitDisabled={disabled}
          onCancel={() => setChoice(null)}
          onSubmit={(otherId) =>
            void mutate(() =>
              runRpcOperation(client, mobileIssueRelate, {
                id: choice.issue.id,
                otherId,
                relation: 'duplicate_of',
                target: { project }
              })
            )
          }
        />
      ) : null}
    </ScrollView>
  )
}
