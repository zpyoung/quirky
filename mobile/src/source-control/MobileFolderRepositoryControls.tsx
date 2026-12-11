import { useState } from 'react'
import { Text, TextInput, View } from 'react-native'
import { ConfirmModal } from '../components/ConfirmModal'
import { PickerModal } from '../components/PickerModal'
import type { GitFolderScmMutation } from '../../../src/shared/git-graph-types'
import type { GitPausedOperation } from '../../../src/shared/git-paused-operation'
import type { MobileGitStatusResult } from './mobile-git-status'
import type { MobileScmResult } from './mobile-scm-operations'
import { styles } from './mobile-source-control-styles'
import { MobileScmAction } from './MobileScmAction'

export function MobileFolderRepositoryControls({
  status,
  metadata,
  busy,
  supported,
  error,
  run,
  openGraph
}: {
  status: MobileGitStatusResult
  metadata: {
    branches: Extract<MobileScmResult, { kind: 'branches' }>
    operation: GitPausedOperation | null
  } | null
  busy: boolean
  supported: boolean
  error: string | null
  run: (command: GitFolderScmMutation) => Promise<boolean>
  openGraph?: () => void
}) {
  const [message, setMessage] = useState('')
  const [branchPicker, setBranchPicker] = useState(false)
  const [newBranch, setNewBranch] = useState<string | null>(null)
  const [abort, setAbort] = useState<GitPausedOperation | null>(null)
  const branches = metadata?.branches
  const operation = metadata?.operation
  const unresolved = status.entries.some((entry) => entry.conflictStatus === 'unresolved')
  const hasPausedState = Boolean(
    operation || unresolved || (status.conflictOperation && status.conflictOperation !== 'unknown')
  )
  const readyToSwitch = Boolean(
    branches?.head && !hasPausedState && !status.didHitLimit && status.entries.length === 0 && !busy
  )
  const canCommit = Boolean(
    metadata &&
    !hasPausedState &&
    !status.didHitLimit &&
    !busy &&
    status.entries.some((entry) => entry.area === 'staged')
  )
  const branchOptions = [
    ...(branches?.local.map((branch) => ({
      value: `local:${branch}`,
      label: branch,
      subtitle: branch === branches.current ? 'current' : 'local'
    })) ?? []),
    ...(branches?.remote.map((branch) => ({
      value: `remote:${branch}`,
      label: branch,
      subtitle: 'remote'
    })) ?? [])
  ]

  return (
    <View style={styles.summaryCard}>
      <Text style={styles.branchText}>{branches?.current ?? 'Repository'}</Text>
      {error ? (
        <Text accessibilityRole="alert" style={styles.actionErrorText}>
          {error}
        </Text>
      ) : null}
      {!supported ? (
        <Text style={styles.stateText}>
          Update the workspace host to edit this repository here.
        </Text>
      ) : null}
      <View style={styles.rowActions}>
        {openGraph ? <MobileScmAction onPress={openGraph}>Git Graph</MobileScmAction> : null}
        {supported && branches ? (
          <>
            <MobileScmAction disabled={!readyToSwitch} onPress={() => setBranchPicker(true)}>
              Switch branch
            </MobileScmAction>
            <MobileScmAction disabled={!readyToSwitch} onPress={() => setNewBranch('')}>
              New branch
            </MobileScmAction>
          </>
        ) : null}
      </View>
      {supported && branches && !readyToSwitch && !busy ? (
        <Text style={styles.stateText}>
          Finish the Git operation and clear local changes before changing branches.
        </Text>
      ) : null}
      {newBranch !== null ? (
        <View style={styles.rowActions}>
          <TextInput
            accessibilityLabel="New branch name"
            placeholder="Branch name"
            value={newBranch}
            onChangeText={setNewBranch}
            style={styles.commitInput}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <MobileScmAction
            disabled={!readyToSwitch || !newBranch.trim()}
            onPress={() => {
              if (branches?.head && readyToSwitch) {
                void run({
                  kind: 'switch',
                  mode: 'create',
                  branch: newBranch.trim(),
                  expectedHead: branches.head
                }).then((ok) => {
                  if (ok) {
                    setNewBranch(null)
                  }
                })
              }
            }}
          >
            Create branch
          </MobileScmAction>
        </View>
      ) : null}
      {supported && !hasPausedState && canCommit ? (
        <View style={styles.rowActions}>
          <TextInput
            accessibilityLabel="Commit message"
            placeholder="Commit message"
            value={message}
            onChangeText={setMessage}
            style={styles.commitInput}
          />
          <MobileScmAction
            disabled={!message.trim() || busy}
            onPress={() => {
              void run({ kind: 'commit', message }).then((ok) => {
                if (ok) {
                  setMessage('')
                }
              })
            }}
          >
            Commit
          </MobileScmAction>
        </View>
      ) : null}
      {supported && operation ? (
        <View style={styles.rowActions}>
          {!unresolved && !status.didHitLimit ? (
            <MobileScmAction
              disabled={busy}
              onPress={() =>
                void run({ kind: 'paused-operation', request: { action: 'continue', operation } })
              }
            >
              {operation.kind === 'merge' ? 'Complete merge' : `Continue ${operation.kind}`}
            </MobileScmAction>
          ) : null}
          <MobileScmAction destructive disabled={busy} onPress={() => setAbort(operation)}>
            Abort {operation.kind}
          </MobileScmAction>
        </View>
      ) : null}
      {branchPicker ? (
        <PickerModal
          visible
          title="Switch branch"
          options={branchOptions}
          selected={branches?.current ? `local:${branches.current}` : ''}
          onClose={() => setBranchPicker(false)}
          onSelect={(value) => {
            setBranchPicker(false)
            if (!branches?.head || !readyToSwitch) {
              return
            }
            const mode = value.startsWith('remote:') ? 'remote' : 'local'
            const branch = value.slice(mode.length + 1)
            if (mode === 'remote' || branch !== branches.current) {
              void run({ kind: 'switch', mode, branch, expectedHead: branches.head })
            }
          }}
        />
      ) : null}
      {abort ? (
        <ConfirmModal
          visible
          title={`Abort ${abort.kind}?`}
          message="This discards changes made while resolving this operation."
          confirmLabel="Abort"
          destructive
          onCancel={() => setAbort(null)}
          onConfirm={() => {
            setAbort(null)
            if (!busy) {
              void run({ kind: 'paused-operation', request: { action: 'abort', operation: abort } })
            }
          }}
        />
      ) : null}
    </View>
  )
}
