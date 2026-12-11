import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, FlatList, Pressable, Text, View } from 'react-native'
import type {
  GitGraphCommitAction,
  GitScmHead,
  GitScmTarget
} from '../../../src/shared/git-graph-types'
import type { RpcClient } from '../transport/rpc-client'
import { ConfirmModal } from '../components/ConfirmModal'
import { PickerModal } from '../components/PickerModal'
import { MobileFolderDiff } from './MobileFolderDiff'
import {
  mobileGraphCommitWrite,
  mobileScmRead,
  type MobileScmResult
} from './mobile-scm-operations'
import { formatCommitTime } from './mobile-git-history'
import { styles } from './mobile-source-control-styles'

const actions = {
  detach: 'Check out commit',
  'cherry-pick': 'Cherry-pick commit',
  revert: 'Revert commit'
} as const
const allRefs = 'all'
type Page = Extract<MobileScmResult, { kind: 'graph' }>['page']
type Details = Extract<MobileScmResult, { kind: 'details' }>

export function MobileGitGraph({
  client,
  target,
  reload = 0,
  active = true,
  initialCommit,
  mutationsEnabled = true,
  onBack,
  onChanged
}: {
  client: RpcClient | null
  target: GitScmTarget
  reload?: number
  active?: boolean
  initialCommit?: string
  mutationsEnabled?: boolean
  onBack: () => void
  onChanged?: () => void
}) {
  const worktree = 'worktree' in target ? target.worktree : undefined
  const folderWorkspaceId = 'folderWorkspaceId' in target ? target.folderWorkspaceId : undefined
  const repositoryPath = 'repositoryPath' in target ? target.repositoryPath : undefined
  const [ref, setRef] = useState(allRefs)
  const [showRefs, setShowRefs] = useState(false)
  const [showActions, setShowActions] = useState(false)
  const [page, setPage] = useState<Page | null>(null)
  const [commit, setCommit] = useState<string | undefined>(initialCommit)
  const [details, setDetails] = useState<{ id: string; value: Details } | null>(null)
  const [file, setFile] = useState<{ path: string; oldPath?: string } | null>(null)
  const [diff, setDiff] = useState<Extract<MobileScmResult, { kind: 'file-diff' }>['diff'] | null>(
    null
  )
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<{
    action: GitGraphCommitAction
    commit: string
    head: GitScmHead
    client: RpcClient
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  const [paging, setPaging] = useState(false)
  const [ageReference] = useState(Date.now)
  const pageLease = useRef(0)
  const actionLease = useRef(0)
  const pageRequest = useRef(false)
  const actionRequest = useRef(false)
  const selection = details && details.id === commit ? details.value : undefined

  useEffect(() => {
    if (!active || !client) {
      return
    }
    const scope = worktree
      ? { worktree }
      : folderWorkspaceId
        ? { folderWorkspaceId, repositoryPath }
        : null
    if (!scope) {
      return
    }
    const lease = ++pageLease.current
    pageRequest.current = false
    setPaging(false)
    setPage(null)
    setError(null)
    void mobileScmRead
      .request(client, {
        target: scope,
        command: { kind: 'graph', ...(ref === allRefs ? {} : { ref }) }
      })
      .then((reply) => {
        const result = mobileScmRead.interpret(reply)
        if (lease === pageLease.current && result.kind === 'graph') {
          setPage(result.page)
        }
      })
      .catch((err: unknown) => {
        if (lease === pageLease.current) {
          setError(err instanceof Error ? err.message : 'Could not load Git Graph.')
        }
      })
    return () => {
      pageLease.current += 1
    }
  }, [active, client, folderWorkspaceId, ref, reload, repositoryPath, retry, worktree])

  useEffect(() => {
    if (!active || !client || !commit) {
      return
    }
    const scope = worktree
      ? { worktree }
      : folderWorkspaceId
        ? { folderWorkspaceId, repositoryPath }
        : null
    if (!scope) {
      return
    }
    let current = true
    void mobileScmRead
      .request(client, { target: scope, command: { kind: 'details', commit } })
      .then((reply) => {
        const result = mobileScmRead.interpret(reply)
        if (current && result.kind === 'details') {
          setDetails({ id: commit, value: result })
        }
      })
      .catch((err: unknown) => {
        if (current) {
          setError(err instanceof Error ? err.message : 'Could not load the commit.')
        }
      })
    return () => {
      current = false
    }
  }, [active, client, commit, folderWorkspaceId, repositoryPath, retry, worktree])

  useEffect(() => {
    if (!active || !client || !commit || !file || !selection) {
      return
    }
    const scope = worktree
      ? { worktree }
      : folderWorkspaceId
        ? { folderWorkspaceId, repositoryPath }
        : null
    if (!scope) {
      return
    }
    let current = true
    void mobileScmRead
      .request(client, {
        target: scope,
        command: {
          kind: 'commit-diff',
          commit,
          parent: selection.compare.summary?.parentOid,
          filePath: file.path,
          oldPath: file.oldPath
        }
      })
      .then((reply) => {
        const result = mobileScmRead.interpret(reply)
        if (current && result.kind === 'file-diff') {
          setDiff(result.diff)
        }
      })
      .catch((err: unknown) => {
        if (current) {
          setError(err instanceof Error ? err.message : 'Could not load the file diff.')
        }
      })
    return () => {
      current = false
    }
  }, [active, client, commit, file, folderWorkspaceId, repositoryPath, retry, selection, worktree])

  useEffect(() => {
    if (active && client) {
      return
    }
    setPending(null)
    setShowActions(false)
    actionLease.current += 1
    actionRequest.current = false
    setBusy(false)
  }, [active, client])

  const loadMore = async () => {
    if (!client || !page?.nextCursor || pageRequest.current) {
      return
    }
    pageRequest.current = true
    setPaging(true)
    const lease = pageLease.current
    try {
      const reply = await mobileScmRead.request(client, {
        target,
        command: { kind: 'graph', cursor: page.nextCursor, ...(ref === allRefs ? {} : { ref }) }
      })
      const result = mobileScmRead.interpret(reply)
      if (lease === pageLease.current && result.kind === 'graph') {
        setPage({
          ...page,
          items: [...page.items, ...result.page.items],
          nextCursor: result.page.nextCursor
        })
      }
    } catch (err) {
      if (lease === pageLease.current) {
        setError(err instanceof Error ? err.message : 'Could not load more commits.')
      }
    } finally {
      if (lease === pageLease.current) {
        pageRequest.current = false
        setPaging(false)
      }
    }
  }

  const prepare = async (action: GitGraphCommitAction) => {
    setShowActions(false)
    if (!client || !commit || actionRequest.current) {
      return
    }
    const lease = ++actionLease.current
    actionRequest.current = true
    setBusy(true)
    try {
      const result = mobileScmRead.interpret(
        await mobileScmRead.request(client, { target, command: { kind: 'branches' } })
      )
      if (lease === actionLease.current && result.kind === 'branches' && result.head?.oid) {
        setPending({ action, commit, head: result.head, client })
      }
    } catch (err) {
      if (lease === actionLease.current) {
        setError(err instanceof Error ? err.message : 'Could not verify the current checkout.')
      }
    } finally {
      if (lease === actionLease.current) {
        setBusy(false)
        actionRequest.current = false
      }
    }
  }

  const apply = async () => {
    if (
      !pending ||
      pending.client !== client ||
      pending.commit !== commit ||
      actionRequest.current
    ) {
      return
    }
    setPending(null)
    const lease = ++actionLease.current
    actionRequest.current = true
    setBusy(true)
    try {
      mobileGraphCommitWrite.interpret(
        await mobileGraphCommitWrite.request(
          client,
          {
            target,
            command: {
              kind: 'commit-action',
              action: pending.action,
              commit: pending.commit,
              expectedHead: pending.head
            }
          },
          { timeoutMs: 30_000 }
        )
      )
      if (lease === actionLease.current) {
        setRetry((value) => value + 1)
        onChanged?.()
      }
    } catch (err) {
      if (lease === actionLease.current) {
        setError(err instanceof Error ? err.message : 'Commit action failed.')
      }
    } finally {
      if (lease === actionLease.current) {
        setBusy(false)
        actionRequest.current = false
      }
    }
  }

  const goBack = () => {
    setError(null)
    if (file) {
      setFile(null)
      setDiff(null)
    } else if (commit) {
      setCommit(undefined)
      setDetails(null)
      actionLease.current += 1
      actionRequest.current = false
      setBusy(false)
    } else {
      onBack()
    }
  }

  return (
    <View style={styles.container}>
      <View style={styles.rowActions}>
        <Pressable accessibilityRole="button" style={styles.bulkButton} onPress={goBack}>
          <Text style={styles.bulkButtonText}>
            {file ? 'Commit details' : commit ? 'Git Graph' : 'Back to changes'}
          </Text>
        </Pressable>
        {!commit ? (
          <Pressable
            accessibilityRole="button"
            style={styles.bulkButton}
            disabled={!page?.refs}
            onPress={() => setShowRefs(true)}
          >
            <Text style={styles.bulkButtonText}>
              {page?.refs?.find((item) => item.id === ref)?.name ?? 'All refs'}
            </Text>
          </Pressable>
        ) : null}
        {mutationsEnabled && commit && !file ? (
          <Pressable
            accessibilityRole="button"
            style={styles.bulkButton}
            disabled={!selection || busy || !client}
            onPress={() => setShowActions(true)}
          >
            <Text style={styles.bulkButtonText}>Commit actions</Text>
          </Pressable>
        ) : null}
      </View>
      {error ? (
        <View style={styles.state}>
          <Text accessibilityRole="alert" style={styles.actionErrorText}>
            {error}
          </Text>
          <Pressable
            accessibilityRole="button"
            style={styles.retryButton}
            onPress={() => setRetry((value) => value + 1)}
          >
            <Text style={styles.retryText}>Refresh</Text>
          </Pressable>
        </View>
      ) : null}
      {file && diff ? (
        <MobileFolderDiff key={file.path} path={file.path} diff={diff} />
      ) : file ? (
        <ActivityIndicator />
      ) : null}
      {!file && commit && selection ? (
        <FlatList
          data={selection.compare.entries}
          keyExtractor={(entry) => entry.path}
          ListHeaderComponent={
            <View style={styles.summaryCard}>
              <Text style={styles.branchText}>{selection.message}</Text>
              <Text style={styles.meta}>{commit.slice(0, 12)}</Text>
              {selection.compare.summary?.errorMessage ? (
                <Text style={styles.actionErrorText}>{selection.compare.summary.errorMessage}</Text>
              ) : null}
            </View>
          }
          ListEmptyComponent={<Text style={styles.stateText}>No changed files</Text>}
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              style={styles.fileRow}
              onPress={() => setFile({ path: item.path, oldPath: item.oldPath })}
            >
              <Text style={styles.filePath}>{item.path}</Text>
            </Pressable>
          )}
        />
      ) : !file && commit && !error ? (
        <ActivityIndicator />
      ) : null}
      {!commit && page ? (
        <FlatList
          data={page.items}
          keyExtractor={(item) => item.id}
          ListEmptyComponent={<Text style={styles.stateText}>No commits</Text>}
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              style={styles.fileRow}
              onPress={() => {
                setError(null)
                setCommit(item.id)
              }}
            >
              <Text style={styles.filePath}>{item.subject || 'Untitled commit'}</Text>
              <Text style={styles.fileMeta}>
                {item.id.slice(0, 7)} {item.author} {formatCommitTime(item.timestamp, ageReference)}
              </Text>
            </Pressable>
          )}
          ListFooterComponent={
            page.nextCursor ? (
              <Pressable
                accessibilityRole="button"
                style={styles.bulkButton}
                disabled={paging}
                onPress={() => void loadMore()}
              >
                <Text style={styles.bulkButtonText}>
                  {paging ? 'Loading…' : 'Load more commits'}
                </Text>
              </Pressable>
            ) : null
          }
        />
      ) : !commit && !error ? (
        <ActivityIndicator />
      ) : null}
      {showRefs && page?.refs ? (
        <PickerModal
          visible
          title="Git refs"
          selected={ref}
          options={[
            { value: allRefs, label: 'All refs' },
            ...page.refs.map((item) => ({
              value: item.id,
              label: item.name,
              subtitle: item.category
            }))
          ]}
          onSelect={(value) => {
            setShowRefs(false)
            setRef(value)
          }}
          onClose={() => setShowRefs(false)}
        />
      ) : null}
      {showActions ? (
        <PickerModal
          visible
          title="Commit actions"
          selected=""
          options={[
            { value: 'detach', label: actions.detach },
            { value: 'cherry-pick', label: actions['cherry-pick'] },
            { value: 'revert', label: actions.revert }
          ]}
          onSelect={(value) => {
            if (value === 'detach' || value === 'cherry-pick' || value === 'revert') {
              void prepare(value)
            }
          }}
          onClose={() => setShowActions(false)}
        />
      ) : null}
      {pending ? (
        <ConfirmModal
          visible
          title={`${actions[pending.action]}?`}
          message={`${actions[pending.action]} ${pending.commit.slice(0, 12)} from ${pending.head.ref?.replace(/^refs\/heads\//, '') ?? 'detached HEAD'}?`}
          confirmLabel={actions[pending.action]}
          destructive
          onConfirm={() => void apply()}
          onCancel={() => setPending(null)}
        />
      ) : null}
    </View>
  )
}
