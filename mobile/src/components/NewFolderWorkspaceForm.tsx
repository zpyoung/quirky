import { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import { getRepoExecutionHostId, type ExecutionHostId } from '../../../src/shared/execution-host'
import type { ProjectGroup } from '../../../src/shared/project-group-types'
import { folderWorkspaceKey } from '../../../src/shared/workspace-scope'
import { buildInheritedTagIndex } from '../../../src/shared/worktree-tags/inherited-tags'
import { folderWorkspaceCreate } from '../host-screen/workspace-row-operations'
import { settleCreatedWorkspaceTags } from '../tasks/created-workspace-tags'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  scopeRpcClientToExecutionHost,
  workspaceRouteExecutionHost
} from '../transport/execution-host-scoped-rpc-client'
import { isRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import type { RpcClient } from '../transport/rpc-client'
import { hostProjectGroupsRead } from '../worktree/project-sections-operations'
import { useHostTagNames } from '../worktree/use-host-tag-names'
import { BottomDrawer } from './BottomDrawer'
import { NewWorkspaceTagsField } from './NewWorkspaceTagsField'
import { newWorktreeFormStyles as styles } from './new-worktree-form-styles'

export function NewFolderWorkspaceForm({
  client,
  capabilities,
  onClose,
  onCreated,
  onBusyChange
}: {
  client: RpcClient
  capabilities: readonly string[]
  onClose: () => void
  onCreated: (id: string, name: string, executionHost?: ExecutionHostId, warning?: string) => void
  onBusyChange: (busy: boolean) => void
}) {
  useMobileColorScheme()
  const [hostGroups, setHostGroups] = useState<ProjectGroup[] | null>(null)
  const groups = hostGroups?.filter((candidate) => candidate.parentPath != null) ?? null
  const [groupId, setGroupId] = useState('')
  const [name, setName] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [deliveryUnknown, setDeliveryUnknown] = useState(false)
  const submitting = useRef(false)
  const group = groups?.find((candidate) => candidate.id === groupId)
  const executionHost = group
    ? workspaceRouteExecutionHost(client, capabilities, getRepoExecutionHostId(group))
    : null
  const owner = executionHost ? scopeRpcClientToExecutionHost(client, executionHost) : client
  const hostTagNames = useHostTagNames(executionHost === null ? null : owner)
  // Built from every group: a parent without a folder still passes its tags down.
  const tagIndex = useMemo(() => buildInheritedTagIndex([], hostGroups ?? []), [hostGroups])
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    let active = true
    void hostProjectGroupsRead
      .request(client)
      .then((reply) => {
        const result = hostProjectGroupsRead.interpret(reply)
        if (!result.accepted) {
          throw new Error('Could not read project groups from this computer.')
        }
        if (active) {
          setHostGroups(result.value)
        }
      })
      .catch((failure: unknown) => {
        if (active) {
          setHostGroups([])
          setError(failure instanceof Error ? failure.message : 'Could not read project groups.')
        }
      })
    return () => {
      active = false
    }
  }, [client])

  async function createFolder() {
    if (!group || !name.trim() || submitting.current || deliveryUnknown) {
      return
    }
    if (executionHost === null || client.getState() !== 'connected') {
      setError('Reconnect to the project group’s computer before creating a workspace.')
      return
    }
    if (tags.length > 0 && hostTagNames === null) {
      setError('This computer can’t assign tags yet. Remove them, or try again in a moment.')
      return
    }
    submitting.current = true
    setBusy(true)
    onBusyChange(true)
    setError('')
    try {
      const { folderWorkspace } = folderWorkspaceCreate.interpret(
        await folderWorkspaceCreate.request(
          owner,
          {
            projectGroupId: group.id,
            name: name.trim(),
            ...(group.connectionId === undefined ? {} : { connectionId: group.connectionId }),
            ...(tags.length > 0 ? { tags } : {})
          },
          { timeoutMs: 90_000, failWhenDisconnected: true }
        )
      )
      const warning = await settleCreatedWorkspaceTags({
        client: owner,
        target: { folderWorkspaceId: folderWorkspace.id },
        assigned: folderWorkspace.tags,
        requested: tags
      })
      if (mounted.current) {
        onCreated(
          folderWorkspaceKey(folderWorkspace.id),
          folderWorkspace.name,
          executionHost,
          warning
        )
      }
    } catch (failure) {
      if (isRpcDeliveryUnknown(failure)) {
        setDeliveryUnknown(true)
      } else {
        setError(
          failure instanceof Error ? failure.message : 'Could not create the folder workspace.'
        )
      }
    } finally {
      submitting.current = false
      setBusy(false)
      onBusyChange(false)
    }
  }

  return (
    <BottomDrawer
      visible
      onClose={() => {
        if (!submitting.current) {
          onClose()
        }
      }}
    >
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          New folder workspace
        </Text>
      </View>
      {groups === null ? <Text style={styles.emptyText}>Loading project groups…</Text> : null}
      {groups?.length === 0 && !error ? (
        <Text style={styles.emptyText}>
          Create a project group with a folder in Quirky on the computer first.
        </Text>
      ) : null}
      {groups && groups.length > 0 ? (
        <>
          <View style={styles.field} accessibilityRole="radiogroup">
            <Text style={styles.label}>Project group</Text>
            {groups.map((candidate) => (
              <Pressable
                key={candidate.id}
                accessibilityRole="radio"
                accessibilityState={{ checked: groupId === candidate.id, disabled: busy }}
                style={styles.fieldButton}
                disabled={busy}
                onPress={() => setGroupId(candidate.id)}
              >
                <Text style={styles.fieldButtonText}>
                  {groupId === candidate.id ? '✓ ' : ''}
                  {candidate.name}
                </Text>
                <Text style={styles.emptyText} numberOfLines={1}>
                  {candidate.parentPath}
                </Text>
              </Pressable>
            ))}
          </View>
          <View style={styles.field}>
            <Text style={styles.label}>Name</Text>
            <TextInput
              style={styles.input}
              value={name}
              onChangeText={setName}
              accessibilityLabel="Workspace name"
              maxLength={200}
              editable={!busy}
              placeholder="Workspace name"
              placeholderTextColor={colors.textMuted}
            />
          </View>
          {hostTagNames !== null || tags.length > 0 ? (
            <NewWorkspaceTagsField
              hostTagNames={hostTagNames ?? []}
              inherited={
                group ? tagIndex.inheritedFromGroup(group.id, getRepoExecutionHostId(group)) : []
              }
              value={tags}
              onChange={setTags}
              disabled={busy}
            />
          ) : null}
          <Text style={styles.emptyText}>
            The folder is shared. Quirky runs the project group’s configured setup, if any.
          </Text>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              style={[
                styles.createButton,
                (!group || !name.trim() || busy || deliveryUnknown) && styles.createButtonDisabled
              ]}
              disabled={!group || !name.trim() || busy || deliveryUnknown}
              onPress={() => void createFolder()}
            >
              <Text style={styles.createText}>{busy ? 'Creating…' : 'Create workspace'}</Text>
            </Pressable>
          </View>
        </>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </BottomDrawer>
  )
}
