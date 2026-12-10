import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import {
  Clipboard,
  Copy,
  FilePlus,
  FolderPlus,
  ImagePlus,
  Pencil,
  Trash2,
  Share,
  Upload
} from 'lucide-react-native'
import { ActionSheetModal, type ActionSheetAction } from '../components/ActionSheetModal'
import { ConfirmModal } from '../components/ConfirmModal'
import { TextInputModal } from '../components/TextInputModal'
import { useClipboardWriter } from '../platform/clipboard'
import { useMobileFileHandoff } from './use-mobile-file-handoff'
import { isRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import type { RpcClient } from '../transport/rpc-client'
import { base64DecodedByteLength } from '../../../src/shared/agent-session-attachments'
import { useMediaPicker } from '../platform/media-picker'
import { stageWorkspaceFile } from './mobile-staged-workspace-file'
import {
  childWorkspacePath,
  mutateWorkspaceFile,
  pinWorkspaceFileMutation,
  type WorkspaceFileMutation
} from './mobile-workspace-file-mutations'
import type { TreeNode } from './file-tree'

export type FileActionTarget = Pick<TreeNode, 'relativePath' | 'name' | 'kind' | 'isSymlink'>
export const ROOT_FILE_ACTION_TARGET: FileActionTarget = {
  relativePath: '',
  name: 'Workspace files',
  kind: 'directory'
}

type NamedAction = 'file' | 'folder' | 'rename' | 'copy'
type ActionForm = { target: FileActionTarget } & ({ kind: NamedAction } | { kind: 'delete' })
const namedActions = {
  file: { label: 'New file', icon: FilePlus },
  folder: { label: 'New folder', icon: FolderPlus },
  rename: { label: 'Rename', icon: Pencil },
  copy: { label: 'Duplicate', icon: Copy }
}

export function MobileFileExplorerActions({
  client,
  worktreeId,
  target,
  canMutate,
  canUpload,
  onClose,
  onChanged,
  onMessage
}: {
  client: RpcClient | null
  worktreeId: string
  target: FileActionTarget | null
  canMutate: boolean
  canUpload: boolean
  onClose: () => void
  onChanged: (parent: string) => void
  onMessage: (message: string) => void
}) {
  const clipboard = useClipboardWriter()
  const handoff = useMobileFileHandoff()
  const pendingShare = useRef<(() => void) | null>(null)
  useFocusEffect(useCallback(() => () => pendingShare.current?.(), []))
  const picker = useMediaPicker()
  const [form, setForm] = useState<ActionForm | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const busyRef = useRef(false)
  const lease = useRef(0)
  const currentClient = useRef(client)
  useLayoutEffect(() => {
    currentClient.current = client
  }, [client])
  useLayoutEffect(
    () => () => {
      lease.current++
    },
    [worktreeId]
  )

  const run = async (selected: ActionForm, name?: string) => {
    if (!client || !canMutate || busyRef.current) {
      return
    }
    const { kind, target } = selected
    const path = target.relativePath
    const parent =
      kind === 'file' || kind === 'folder'
        ? path
        : path.slice(0, Math.max(0, path.lastIndexOf('/')))
    const revision = lease.current
    const active = () => lease.current === revision
    busyRef.current = true
    setBusy(true)
    setError(undefined)
    try {
      let mutation: WorkspaceFileMutation
      if (kind === 'delete') {
        mutation = { kind, path, recursive: target.kind === 'directory' && !target.isSymlink }
      } else {
        const destination = childWorkspacePath(parent, name ?? '')
        mutation =
          kind === 'file' || kind === 'folder'
            ? { kind, path: destination }
            : { kind, path, destination }
      }
      const pin = await pinWorkspaceFileMutation(
        client,
        worktreeId,
        () => active() && currentClient.current === client
      )
      await mutateWorkspaceFile(client, pin, mutation)
      if (active()) {
        setForm(null)
        if (currentClient.current === client) {
          onChanged(parent)
        }
      }
    } catch (failure) {
      if (active()) {
        const uncertain = isRpcDeliveryUnknown(failure)
        const message = uncertain
          ? 'The host did not confirm the change. Check the folder before trying again.'
          : failure instanceof Error
            ? failure.message
            : 'Unable to change this file.'
        if (kind === 'delete' || uncertain) {
          setForm(null)
          onMessage(message)
        } else {
          setError(message)
        }
        if (uncertain && currentClient.current === client) {
          onChanged(parent)
        }
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const upload = async (parent: string, photos: boolean) => {
    if (!client || !canUpload || busyRef.current) {
      return
    }
    const revision = lease.current
    const active = () => revision === lease.current
    busyRef.current = true
    setBusy(true)
    let completed = 0
    let skipped = 0
    let name = ''
    try {
      const pin = await pinWorkspaceFileMutation(
        client,
        worktreeId,
        () => active() && currentClient.current === client
      )
      const files = photos ? picker.pickImages('library', true) : picker.pickFiles()
      for await (const file of files) {
        pin.ensureCurrent()
        name = ('name' in file ? file.name : file.fileName) ?? `photo-${completed + skipped + 1}`
        const bytes = 'byteLength' in file ? file.byteLength : base64DecodedByteLength(file.base64)
        for (let copy = 0; ; copy++) {
          try {
            const relativePath = childWorkspacePath(parent, copy ? duplicateName(name, copy) : name)
            onMessage(`Uploading ${name}…`)
            await stageWorkspaceFile({
              client,
              pin,
              relativePath,
              base64: file.base64,
              bytes,
              onProgress: (sent, total) => {
                if (active()) {
                  onMessage(`Uploading ${name} · ${Math.floor((sent / total) * 100)}%`)
                }
              }
            })
            completed++
            break
          } catch (err) {
            if (!(err instanceof Error) || !/EEXIST|already exists/i.test(err.message)) {
              throw err
            }
            if (copy >= 99) {
              skipped++
              break
            }
          }
        }
      }
      if (active()) {
        onMessage(
          completed || skipped
            ? `${completed} uploaded${skipped ? ` · ${skipped} skipped (name already in use)` : ''}`
            : ''
        )
      }
    } catch (err) {
      if (active()) {
        const message = isRpcDeliveryUnknown(err)
          ? 'The host did not confirm the upload. Check the folder before trying again.'
          : err instanceof Error
            ? err.message
            : 'Unable to upload.'
        onMessage(
          `${completed ? `${completed} uploaded. ` : ''}${name ? `${name}: ` : ''}${message}`
        )
      }
    } finally {
      if (active() && currentClient.current === client && (completed || name)) {
        onChanged(parent)
      }
      busyRef.current = false
      setBusy(false)
    }
  }

  const begin = (target: FileActionTarget, kind: NamedAction | 'delete') => {
    setError(undefined)
    setForm(kind === 'delete' ? { target, kind } : { target, kind })
  }
  const actions: ActionSheetAction[] = []
  if (target) {
    const named = (kind: NamedAction) =>
      actions.push({
        ...namedActions[kind],
        closeBeforePress: true,
        onPress: () => begin(target, kind)
      })
    if (canMutate && target.kind === 'directory' && !target.isSymlink) {
      named('file')
      named('folder')
    }
    if (canUpload && target.kind === 'directory' && !target.isSymlink) {
      actions.push(
        {
          label: 'Upload files',
          icon: Upload,
          disabled: busy,
          closeBeforePress: true,
          hint: 'Keeps both if a name is taken',
          onPress: () => void upload(target.relativePath, false)
        },
        {
          label: 'Upload photos',
          icon: ImagePlus,
          disabled: busy,
          closeBeforePress: true,
          hint: 'Keeps both if a name is taken',
          onPress: () => void upload(target.relativePath, true)
        }
      )
    }
    if (target.relativePath) {
      if (client && handoff && target.kind !== 'directory') {
        actions.push({
          label: 'Share file',
          icon: Share,
          closeBeforePress: true,
          onPress: () => {
            pendingShare.current?.()
            let pending = true
            pendingShare.current = () => {
              if (pending) {
                pending = false
                handoff.cancel()
              }
            }
            onMessage(`Preparing ${target.name}…`)
            void handoff.open({ worktreeId, relativePath: target.relativePath }, 'share').then(
              () => {
                if (pending) {
                  pending = false
                  onMessage('')
                }
              },
              (error: unknown) => {
                if (pending) {
                  pending = false
                  onMessage(error instanceof Error ? error.message : 'Unable to share this file.')
                }
              }
            )
          }
        })
      }
      if (canMutate) {
        named('rename')
        if (target.kind !== 'directory' && !target.isSymlink) {
          named('copy')
        }
        actions.push({
          label: 'Delete',
          icon: Trash2,
          destructive: true,
          closeBeforePress: true,
          onPress: () => begin(target, 'delete')
        })
      }
      actions.push({
        label: 'Copy relative path',
        icon: Clipboard,
        onPress: () => {
          void clipboard
            .writeText(target.relativePath)
            .catch(() => onMessage('Could not copy the path.'))
        }
      })
    }
  }

  const namedForm = form && form.kind !== 'delete' ? form : null
  return (
    <>
      <ActionSheetModal
        visible={target !== null}
        title={target?.name}
        actions={actions}
        onClose={onClose}
      />
      <TextInputModal
        visible={namedForm !== null}
        title={namedForm ? namedActions[namedForm.kind].label : ''}
        message={error}
        defaultValue={
          namedForm?.kind === 'rename'
            ? namedForm.target.name
            : namedForm?.kind === 'copy'
              ? duplicateName(namedForm.target.name)
              : ''
        }
        submitLabel={busy ? 'Saving…' : namedForm?.kind === 'copy' ? 'Duplicate' : 'Save'}
        submitDisabled={busy || !canMutate}
        selectTextOnFocus
        onSubmit={(name) => {
          if (namedForm) {
            void run(namedForm, name)
          }
        }}
        onCancel={() => {
          if (!busyRef.current) {
            setForm(null)
          }
        }}
      />
      <ConfirmModal
        visible={form?.kind === 'delete'}
        title={`Delete ${form?.target.name ?? ''}?`}
        message={
          form?.target.kind === 'directory' && !form.target.isSymlink
            ? 'This permanently deletes the folder and its contents.'
            : 'This permanently deletes the file.'
        }
        confirmLabel="Delete"
        destructive
        onConfirm={() => {
          if (form) {
            void run(form)
          }
        }}
        onCancel={() => setForm(null)}
      />
    </>
  )
}

function duplicateName(name: string, index = 1): string {
  const dot = name.lastIndexOf('.')
  const suffix = index === 1 ? ' copy' : ` copy ${index}`
  return dot > 0 ? `${name.slice(0, dot)}${suffix}${name.slice(dot)}` : `${name}${suffix}`
}
