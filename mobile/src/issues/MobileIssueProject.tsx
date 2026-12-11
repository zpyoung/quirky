import { useCallback, useState } from 'react'
import { FlatList, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { ISSUE_KINDS, type IssueKind } from '../../../src/shared/issues/issue-types'
import { LoadingSpinner } from '../components/LoadingSpinner'
import { MobileLoadErrorState } from '../components/MobileLoadErrorState'
import { MobileMarkdown } from '../components/MobileMarkdown'
import { MobileSearchField } from '../components/MobileSearchField'
import { MobileSegmentedControl } from '../components/MobileSegmentedControl'
import { colors } from '../theme/mobile-theme'
import type { RpcClient } from '../transport/rpc-client'
import { runRpcOperation } from '../transport/rpc-operation'
import { MobileIssueAttachments } from './MobileIssueAttachments'
import { MobileIssueButton } from './MobileIssueButton'
import { MobileIssueTriage } from './MobileIssueTriage'
import { mobileIssueCreate, mobileIssueGet, mobileIssueList } from './mobile-issues-operations'
import {
  issueKindLabels,
  issuePriorityLabels,
  issueStatusLabels,
  issueStyles as styles
} from './mobile-issues-styles'
import { useMobileIssuesQuery, useMobileIssuesRevision } from './use-mobile-issues-query'

const BROWSE_LIMIT = 100
const VIEWS = [
  { value: 'browse', label: 'Browse' },
  { value: 'triage', label: 'Triage' }
] as const
const KINDS = ISSUE_KINDS.map((value) => ({ value, label: issueKindLabels[value] }))

type Scope = { client: RpcClient; project: string }

export function MobileIssueProject({
  client,
  project,
  relayed,
  connected,
  supportsAttachments
}: Scope & { relayed: boolean; connected: boolean; supportsAttachments: boolean }) {
  const [view, setView] = useState<(typeof VIEWS)[number]['value']>('browse')
  const [selected, setSelected] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const { revision, refresh } = useMobileIssuesRevision(client, project, relayed, connected)
  if (creating) {
    return (
      <MobileIssueCreate
        client={client}
        project={project}
        connected={connected}
        onCancel={() => setCreating(false)}
        onOpen={(id) => {
          setCreating(false)
          setSelected(id)
          refresh()
        }}
      />
    )
  }
  if (selected) {
    return (
      <MobileIssueDetail
        client={client}
        project={project}
        id={selected}
        revision={revision}
        connected={connected}
        supportsAttachments={supportsAttachments}
        refresh={refresh}
        onBack={() => setSelected(null)}
      />
    )
  }
  return (
    <View style={styles.fill}>
      <View style={styles.toolbar}>
        <MobileSegmentedControl segments={VIEWS} selected={view} onSelect={setView} fill />
        <View style={styles.actions}>
          <MobileIssueButton
            label="New issue"
            onPress={() => setCreating(true)}
            primary
            disabled={!connected}
          />
          <MobileIssueButton label="Refresh" onPress={refresh} disabled={!connected} />
        </View>
      </View>
      {view === 'triage' ? (
        <MobileIssueTriage
          client={client}
          project={project}
          revision={revision}
          refresh={refresh}
          onOpen={setSelected}
          connected={connected}
        />
      ) : (
        <MobileIssueBrowse
          client={client}
          project={project}
          revision={revision}
          onOpen={setSelected}
        />
      )}
    </View>
  )
}

function MobileIssueBrowse({
  client,
  project,
  revision,
  onOpen
}: Scope & { revision: number; onOpen: (id: string) => void }) {
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const read = useCallback(
    () =>
      runRpcOperation(client, mobileIssueList, {
        target: { project },
        ...(query ? { text: query } : {}),
        limit: BROWSE_LIMIT
      }),
    [client, project, query]
  )
  const { value, error, retry } = useMobileIssuesQuery(read, revision)
  const search = () => setQuery(input.trim())
  return (
    <View style={styles.fill}>
      <View style={styles.toolbar}>
        <MobileSearchField
          value={input}
          onChangeText={setInput}
          placeholder="Search issues"
          onSubmitEditing={search}
          onClear={() => {
            setInput('')
            setQuery('')
          }}
        />
        {input.trim() !== query ? <MobileIssueButton label="Search" onPress={search} /> : null}
      </View>
      {error ? (
        <MobileLoadErrorState message={error} onRetry={retry} />
      ) : !value ? (
        <LoadingSpinner size={22} color={colors.textMuted} />
      ) : (
        <FlatList
          data={value}
          keyExtractor={(issue) => issue.id}
          renderItem={({ item }) => (
            <Pressable
              style={({ pressed }) => [styles.row, pressed && styles.pressed]}
              onPress={() => onOpen(item.id)}
              accessibilityRole="button"
            >
              <Text style={styles.title}>{item.title}</Text>
              <Text style={styles.meta}>
                {item.id} · {issueStatusLabels[item.status]} · {issuePriorityLabels[item.priority]}
              </Text>
            </Pressable>
          )}
          ListEmptyComponent={
            <Text style={styles.empty}>
              {query ? 'No issues match your search.' : 'No issues in this project yet.'}
            </Text>
          }
          ListFooterComponent={
            value.length === BROWSE_LIMIT ? (
              <Text style={styles.empty}>
                Showing the first {BROWSE_LIMIT} issues. Search to narrow the results.
              </Text>
            ) : null
          }
          keyboardShouldPersistTaps="handled"
        />
      )}
    </View>
  )
}

function MobileIssueDetail({
  client,
  project,
  id,
  revision,
  connected,
  supportsAttachments,
  refresh,
  onBack
}: Scope & {
  id: string
  revision: number
  connected: boolean
  supportsAttachments: boolean
  refresh: () => void
  onBack: () => void
}) {
  const read = useCallback(
    () => runRpcOperation(client, mobileIssueGet, { id, target: { project } }),
    [client, id, project]
  )
  const { value, error, retry } = useMobileIssuesQuery(read, revision)
  const issue = value?.issue
  const comments = value?.activity.filter(
    (activity) => activity.type === 'comment' && activity.body
  )
  return (
    <View style={styles.fill}>
      <View style={styles.toolbar}>
        <MobileIssueButton label="Back to issues" onPress={onBack} />
      </View>
      {error ? (
        <MobileLoadErrorState message={error} onRetry={retry} />
      ) : !issue ? (
        <LoadingSpinner size={22} color={colors.textMuted} />
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.meta}>
            {issue.id} · {issueKindLabels[issue.kind]} · {issueStatusLabels[issue.status]} ·{' '}
            {issuePriorityLabels[issue.priority]}
          </Text>
          <Text style={styles.title} accessibilityRole="header">
            {issue.title}
          </Text>
          <MobileMarkdown content={issue.description} fallback="No description." />
          {supportsAttachments ? (
            <MobileIssueAttachments
              client={client}
              project={project}
              id={id}
              attachments={value?.attachments}
              connected={connected}
              refresh={refresh}
            />
          ) : null}
          {comments?.length ? <Text style={styles.section}>Comments</Text> : null}
          {comments?.map((comment) => (
            <View key={comment.id} style={styles.card}>
              <MobileMarkdown content={comment.body} />
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  )
}

function MobileIssueCreate({
  client,
  project,
  connected,
  onCancel,
  onOpen
}: Scope & { connected: boolean; onCancel: () => void; onOpen: (id: string) => void }) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [kind, setKind] = useState<IssueKind>('task')
  const [matches, setMatches] = useState<readonly { issue: { id: string; title: string } }[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const create = async (notDuplicate: boolean) => {
    if (busy || !connected || !title.trim()) {
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = await runRpcOperation(client, mobileIssueCreate, {
        target: { project },
        kind,
        title: title.trim(),
        description: description.trim(),
        ...(notDuplicate ? { notDuplicate } : {})
      })
      if (result.kind === 'created') {
        onOpen(result.issue.id)
      } else {
        setMatches(result.matches)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <ScrollView
      style={styles.fill}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={styles.title} accessibilityRole="header">
        New issue
      </Text>
      <Text style={styles.meta}>New issues start in Backlog.</Text>
      <MobileSegmentedControl
        segments={KINDS}
        selected={kind}
        onSelect={(value) => {
          setKind(value)
          setMatches([])
        }}
        disabled={busy}
        fill
      />
      <TextInput
        accessibilityLabel="Issue title"
        value={title}
        onChangeText={(value) => {
          setTitle(value)
          setMatches([])
        }}
        placeholder="Issue title"
        placeholderTextColor={colors.textMuted}
        style={styles.input}
        maxLength={300}
        editable={!busy}
      />
      <TextInput
        accessibilityLabel="Description"
        value={description}
        onChangeText={setDescription}
        placeholder="Description (optional)"
        placeholderTextColor={colors.textMuted}
        style={[styles.input, styles.notes]}
        multiline
        editable={!busy}
      />
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      {matches.length ? <Text style={styles.section}>Similar issues</Text> : null}
      {matches.map(({ issue }) => (
        <Pressable
          style={styles.row}
          key={issue.id}
          accessibilityRole="button"
          disabled={busy}
          onPress={() => onOpen(issue.id)}
        >
          <Text style={styles.title}>
            {issue.id} · {issue.title}
          </Text>
        </Pressable>
      ))}
      <View style={styles.actions}>
        <MobileIssueButton label="Cancel" onPress={onCancel} disabled={busy} />
        <MobileIssueButton
          label={matches.length ? 'Create anyway' : 'Create issue'}
          primary
          disabled={busy || !connected || !title.trim()}
          onPress={() => void create(matches.length > 0)}
        />
      </View>
    </ScrollView>
  )
}
