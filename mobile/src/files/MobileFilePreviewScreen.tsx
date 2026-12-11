import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DocumentEditDraftOffer } from '../components/DocumentEditDraftOffer'
import { useDocumentEditDraft } from '../device-store/use-document-edit-draft'
import { Alert, Pressable, Text, View } from 'react-native'
import { SafeAreaView, useSafeAreaFrame } from 'react-native-safe-area-context'
import { ChevronLeft, Pencil, Save } from 'lucide-react-native'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import { getWorktreeLabel } from '../session/worktree-label'
import { colors, spacing } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useForceReconnect } from '../transport/host-client-hooks'
import { useWorkspaceClient } from '../transport/use-workspace-client'
import { connectionRetryAction } from '../transport/connection-retry-action'
import { MOBILE_FILE_MUTATION_RUNTIME_CAPABILITY } from '../../../src/shared/files-runtime-capabilities'
import { FILE_WRITE_IDENTICAL_RUNTIME_CAPABILITY } from '../../../src/shared/file-write-disk-precondition'
import { GIT_BLAME_CAPABILITY } from '../../../src/shared/source-control-runtime-capabilities'
import { useOptionalHostProtocolGates } from '../components/host-protocol-gates-context'
import {
  pinWorkspaceFileMutation,
  saveWorkspaceFile,
  type WorkspaceFileMutationPin
} from './mobile-workspace-file-mutations'
import { isRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import {
  loadMobileFilePreview,
  previewError,
  saveMobileTerminalArtifactPreview,
  type MobileFilePreviewSource,
  type MobileFilePreviewResult
} from './mobile-file-preview-request'
import { ConfirmModal } from '../components/ConfirmModal'
import { MobileFilePreviewBody } from './MobileFilePreviewBody'
import { MobileFileBlame } from './MobileFileBlame'
import {
  displayNameFromPreviewPath,
  type MobileFilePreviewRouteState
} from './mobile-file-preview-route'
import { previewSourceFromRoute, sourceKeyForPreview } from './mobile-file-preview-source'
import { normalizeMobileFilePreviewLineColumn } from './mobile-file-preview-line-column'
import {
  hasUnsavedMobileTerminalArtifactDraft,
  isEditableMobileTerminalArtifactPreview,
  shouldKeepDirtyDraftOnPreviewLoadResult
} from './mobile-file-preview-editability'
import { filePreviewStyles as styles } from './mobile-file-preview-styles'
import { mobileMarkdownFileLink } from './mobile-markdown-file-link'
import { useMobileFilePreviewBack } from './use-mobile-file-preview-back'

type Props = {
  route: MobileFilePreviewRouteState
}

export function MobileFilePreviewScreen({ route }: Props) {
  useMobileColorScheme()
  // Why: every workspace screen uses the handoff so it shares the route chunk; else the bundle overruns its asset budget.
  const router = useWorkspaceRouteHandoff()
  const previewParams = route.ok ? route.params : null
  const { client, state: connState } = useWorkspaceClient(previewParams?.hostId)
  const forceReconnect = useForceReconnect()
  const [preview, setPreview] = useState<MobileFilePreviewResult>(() =>
    route.ok ? { status: 'loading', message: 'Loading preview...' } : previewError(route.message)
  )
  const [draftContent, setDraftContent] = useState('')
  const [savedContent, setSavedContent] = useState('')
  const [saveError, setSaveError] = useState('')
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [startingEdit, setStartingEdit] = useState(false)
  const [workspaceEdit, setWorkspaceEdit] = useState<{
    client: NonNullable<typeof client>
    key: string
    pin: WorkspaceFileMutationPin
  } | null>(null)
  const startingEditRef = useRef(false)
  const editRevisionRef = useRef(0)
  const saveRevisionRef = useRef(0)
  const draftContentRef = useRef(draftContent)
  const savedContentRef = useRef(savedContent)
  const draftSourceKeyRef = useRef<string | null>(null)
  const { width, height } = useSafeAreaFrame()
  const routePreviewSource = useMemo(
    () => (previewParams ? previewSourceFromRoute(previewParams) : null),
    [previewParams]
  )
  const [previewSource, setPreviewSource] = useState<MobileFilePreviewSource | null>(
    routePreviewSource
  )
  const previewSourceKey = useMemo(() => sourceKeyForPreview(previewSource), [previewSource])
  const routePreviewSourceKey = useMemo(
    () => sourceKeyForPreview(routePreviewSource),
    [routePreviewSource]
  )
  const hostId = previewParams?.hostId
  const connectedClient = connState === 'connected' ? client : null
  const gates = useOptionalHostProtocolGates()
  const capabilities =
    connectedClient && !gates?.statusPending ? gates?.hostCapabilities : undefined
  const canWriteWorkspaceFile =
    capabilities?.includes(MOBILE_FILE_MUTATION_RUNTIME_CAPABILITY) === true &&
    capabilities.includes(FILE_WRITE_IDENTICAL_RUNTIME_CAPABILITY)
  const isEditingWorkspaceFile =
    previewSource?.source === 'worktree' &&
    workspaceEdit !== null &&
    workspaceEdit.key === previewSourceKey &&
    previewSourceKey === routePreviewSourceKey
  const previewSourceKeyRef = useRef(previewSourceKey)
  // Grant-only refreshes keep the source key, so loads read the source here instead of re-running.
  const previewSourceRef = useRef(previewSource)
  const previewLoadRevisionRef = useRef(0)

  useLayoutEffect(
    () => () => {
      saveRevisionRef.current += 1
      editRevisionRef.current += 1
      previewLoadRevisionRef.current += 1
      startingEditRef.current = false
      setStartingEdit(false)
      setWorkspaceEdit(null)
      savingRef.current = false
      setSaving(false)
    },
    [hostId, routePreviewSourceKey]
  )
  const lineColumn = useMemo(
    () =>
      previewParams
        ? normalizeMobileFilePreviewLineColumn(previewParams.line, previewParams.column)
        : null,
    [previewParams]
  )

  useEffect(() => {
    setPreviewSource(routePreviewSource)
    draftSourceKeyRef.current = null
  }, [hostId, routePreviewSource])

  useEffect(() => {
    previewSourceKeyRef.current = previewSourceKey
  }, [previewSourceKey])

  useEffect(() => {
    previewSourceRef.current = previewSource
  }, [previewSource])

  useEffect(() => {
    draftContentRef.current = draftContent
  }, [draftContent])

  useEffect(() => {
    savedContentRef.current = savedContent
  }, [savedContent])

  const loadPreview = useCallback(async () => {
    const revision = ++previewLoadRevisionRef.current
    const loadSourceKey = previewSourceKey
    const loadSource = previewSourceRef.current
    const isCurrent = () =>
      revision === previewLoadRevisionRef.current && previewSourceKeyRef.current === loadSourceKey
    if (!previewParams || !loadSource || loadSourceKey !== routePreviewSourceKey) {
      setPreview(previewError(route.ok ? 'Unable to load preview' : route.message))
      return
    }
    if (isEditingWorkspaceFile) {
      return
    }
    const preserveDirtyDraft =
      draftSourceKeyRef.current === previewSourceKey &&
      draftContentRef.current !== savedContentRef.current
    if (!client || connState !== 'connected') {
      if (preserveDirtyDraft) {
        setSaveError('Waiting for desktop...')
        return
      }
      setPreview({ status: 'waiting', message: 'Waiting for desktop...', reconnect: true })
      return
    }
    if (!preserveDirtyDraft) {
      setPreview({ status: 'loading', message: 'Loading preview...' })
    }
    setSaveError('')
    try {
      const result = await loadMobileFilePreview(client, loadSource, undefined, {
        isCurrent,
        onTerminalArtifactSourceRefreshed: (source) => {
          if (isCurrent()) {
            previewSourceRef.current = source
            setPreviewSource(source)
          }
        },
        refreshGrant: true
      })
      if (!isCurrent()) {
        return
      }
      if (shouldKeepDirtyDraftOnPreviewLoadResult(preserveDirtyDraft, result)) {
        setSaveError(result.message)
        return
      }
      const loadedContent =
        result.status === 'ready' && result.kind !== 'image' && result.kind !== 'media'
          ? result.content
          : result.status === 'empty'
            ? ''
            : null
      if (loadedContent !== null) {
        if (!preserveDirtyDraft) {
          setDraftContent(loadedContent)
          setSavedContent(loadedContent)
        }
        draftSourceKeyRef.current = previewSourceKey
      }
      setPreview(result)
    } catch (err) {
      if (!isCurrent()) {
        return
      }
      const message = err instanceof Error ? err.message : 'Unable to load preview'
      if (preserveDirtyDraft) {
        setSaveError(message)
        return
      }
      setPreview(previewError(message))
    }
  }, [
    client,
    connState,
    isEditingWorkspaceFile,
    previewParams,
    previewSourceKey,
    route,
    routePreviewSourceKey
  ])

  useEffect(() => {
    void loadPreview()
  }, [loadPreview])

  const retry = useMemo(
    () =>
      connectionRetryAction({
        hostId: previewParams?.hostId,
        needsReconnect:
          preview.status === 'waiting' ||
          (preview.status === 'error' && preview.reconnect) ||
          connState !== 'connected',
        forceReconnect,
        reload: () => void loadPreview()
      }),
    [connState, forceReconnect, loadPreview, preview, previewParams]
  )

  const displayPath =
    previewParams?.source === 'terminalArtifact'
      ? (previewParams.absolutePath ?? '')
      : (previewParams?.relativePath ?? '')
  const title = previewParams?.name ?? displayNameFromPreviewPath(displayPath)
  const worktreeLabel = getWorktreeLabel(
    previewParams?.worktreeName,
    previewParams?.worktreeId ?? ''
  )
  const meta = previewParams ? `${worktreeLabel} - ${displayPath}` : 'Preview'
  const isEditableTerminalArtifact =
    previewSource?.source === 'terminalArtifact' &&
    isEditableMobileTerminalArtifactPreview(preview, previewSource.readOnly === true)
  const isEditable = isEditableTerminalArtifact || isEditingWorkspaceFile
  const canStartWorkspaceEdit =
    previewSource?.source === 'worktree' &&
    canWriteWorkspaceFile &&
    isEditableMobileTerminalArtifactPreview(preview) &&
    (preview.status === 'empty' ||
      (preview.status === 'ready' && 'content' in preview && !preview.content.includes('\uFFFD')))

  const startWorkspaceEdit = async () => {
    if (
      !client ||
      !canStartWorkspaceEdit ||
      !previewSourceKey ||
      previewSource?.source !== 'worktree' ||
      startingEditRef.current
    ) {
      return
    }
    const revision = editRevisionRef.current
    const loadRevision = ++previewLoadRevisionRef.current
    const isCurrent = () => revision === editRevisionRef.current
    startingEditRef.current = true
    setStartingEdit(true)
    setSaveError('')
    try {
      const pin = await pinWorkspaceFileMutation(client, previewSource.worktreeId, isCurrent)
      const fresh = await loadMobileFilePreview(client, previewSource)
      pin.ensureCurrent()
      if (previewLoadRevisionRef.current !== loadRevision) {
        return
      }
      const content =
        fresh.status === 'empty'
          ? ''
          : fresh.status === 'ready' && 'content' in fresh && !fresh.truncated
            ? fresh.content
            : null
      if (content === null || content.includes('\uFFFD')) {
        setPreview(fresh)
        throw new Error('This file cannot be edited as complete UTF-8 text.')
      }
      draftSourceKeyRef.current = previewSourceKey
      setPreview(fresh)
      setSavedContent(content)
      setDraftContent(content)
      setWorkspaceEdit({ client, pin, key: previewSourceKey })
    } catch (error) {
      if (isCurrent()) {
        setSaveError(error instanceof Error ? error.message : 'Unable to start editing')
      }
    } finally {
      if (isCurrent()) {
        startingEditRef.current = false
        setStartingEdit(false)
      }
    }
  }
  const editDraft = useDocumentEditDraft({
    hostId: previewParams?.hostId,
    documentId: isEditable ? previewSourceKey : null,
    base: draftSourceKeyRef.current === previewSourceKey ? savedContent : null,
    content: draftContent,
    editable: isEditable,
    onRestore: setDraftContent
  })
  const canSave =
    isEditable &&
    !!connectedClient &&
    draftSourceKeyRef.current === previewSourceKey &&
    draftContent !== savedContent
  const hasUnsavedDraft =
    (isEditingWorkspaceFile &&
      draftSourceKeyRef.current === previewSourceKey &&
      draftContent !== savedContent) ||
    hasUnsavedMobileTerminalArtifactDraft({
      source: previewSource?.source,
      draftSourceKey: draftSourceKeyRef.current,
      previewSourceKey,
      draftContent,
      savedContent
    })

  const save = useCallback(async () => {
    if (!client || !previewSource || !canSave || savingRef.current) {
      return
    }
    savingRef.current = true
    const saveRevision = ++saveRevisionRef.current
    const isCurrentSave = () => saveRevisionRef.current === saveRevision
    setSaving(true)
    setSaveError('')
    try {
      if (previewSource.source === 'worktree') {
        if (workspaceEdit?.client !== client) {
          throw new Error('The workspace connection changed. Copy your edits before reopening.')
        }
        const content =
          savedContent.includes('\r\n') && !/(?<!\r)\n/u.test(savedContent)
            ? draftContent.replace(/(?<!\r)\n/gu, '\r\n')
            : draftContent
        await saveWorkspaceFile(
          client,
          workspaceEdit.pin,
          previewSource.relativePath,
          content,
          savedContent
        )
        if (isCurrentSave()) {
          setSavedContent(content)
          if (content !== draftContent) {
            setDraftContent((latest) => (latest === draftContent ? content : latest))
          }
        }
        return
      }
      const result = await saveMobileTerminalArtifactPreview(client, previewSource, draftContent, {
        baseContent: savedContent,
        isCurrent: isCurrentSave,
        onTerminalArtifactSourceRefreshed: (source) => {
          if (isCurrentSave()) {
            previewSourceRef.current = source
            setPreviewSource(source)
          }
        }
      })
      if (!isCurrentSave()) {
        return
      }
      if (result.status === 'saved') {
        setSavedContent(draftContent)
      } else {
        setSaveError(saveErrorMessageFromPreviewResult(result))
      }
    } catch (err) {
      if (!isCurrentSave()) {
        return
      }
      const message = isRpcDeliveryUnknown(err)
        ? 'The host did not confirm the save. Your edits are still here.'
        : err instanceof Error
          ? err.message
          : 'Unable to save file'
      setSaveError(message)
    } finally {
      if (isCurrentSave()) {
        savingRef.current = false
        setSaving(false)
      }
    }
  }, [canSave, client, draftContent, previewSource, savedContent, workspaceEdit])

  // Unmount retires pending saves; a refused back keeps the document and its save alive.
  const leave = useCallback(() => router.back(), [router])
  const { confirmingDiscard, requestBack, stay, discard } = useMobileFilePreviewBack({
    hasUnsavedDraft,
    leave
  })

  return (
    <View style={styles.container}>
      <SafeAreaView style={styles.header} edges={['top']}>
        <View style={styles.topBar}>
          <Pressable
            style={({ pressed }) => [styles.backButton, pressed && styles.backButtonPressed]}
            onPress={requestBack}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Back to files"
          >
            <ChevronLeft size={22} color={colors.textSecondary} strokeWidth={2.2} />
          </Pressable>
          <View style={styles.titleBlock}>
            <Text style={styles.title} numberOfLines={1}>
              {title || 'Preview'}
            </Text>
            <Text style={styles.meta} numberOfLines={1}>
              {meta}
            </Text>
          </View>
          {isEditable ? (
            <Pressable
              style={[styles.saveButton, (!canSave || saving) && styles.saveButtonDisabled]}
              onPress={() => void save()}
              disabled={!canSave || saving}
              accessibilityLabel={
                isEditableTerminalArtifact ? 'Save terminal artifact' : 'Save file'
              }
            >
              <Save size={18} color={colors.textPrimary} strokeWidth={2.2} />
            </Pressable>
          ) : canStartWorkspaceEdit ? (
            <Pressable
              style={[styles.saveButton, startingEdit && styles.saveButtonDisabled]}
              disabled={startingEdit}
              onPress={() => void startWorkspaceEdit()}
              accessibilityLabel="Edit file"
            >
              <Pencil size={18} color={colors.textPrimary} />
            </Pressable>
          ) : null}
        </View>
      </SafeAreaView>
      {editDraft.offer !== null ? (
        <DocumentEditDraftOffer
          content={editDraft.offer}
          canRestore={editDraft.canRestore}
          onRestore={editDraft.restore}
          onDiscard={editDraft.discard}
        />
      ) : null}
      {!isEditable && saveError ? <Text style={styles.saveErrorText}>{saveError}</Text> : null}
      {connectedClient &&
      capabilities?.includes(GIT_BLAME_CAPABILITY) &&
      !isEditable &&
      previewSource?.source === 'worktree' &&
      previewSourceKey === routePreviewSourceKey &&
      preview.status === 'ready' &&
      'content' in preview &&
      !preview.truncated ? (
        <MobileFileBlame
          key={`${hostId}:${previewSourceKey}`}
          client={connectedClient}
          worktreeId={previewSource.worktreeId}
          relativePath={previewSource.relativePath}
          content={preview.content}
          initialLine={lineColumn?.line}
        />
      ) : null}
      <MobileFilePreviewBody
        preview={preview}
        client={client}
        worktreeId={previewSource?.source === 'worktree' ? previewSource.worktreeId : undefined}
        relativePath={displayPath}
        title={title || 'File'}
        editable={isEditable}
        draftContent={draftContent}
        saveError={saveError}
        lineColumn={lineColumn}
        imageWidth={Math.max(1, width - spacing.md * 2)}
        imageHeight={Math.max(240, height - 160)}
        onDraftChange={setDraftContent}
        onImageError={() =>
          setPreview({ status: 'error', message: 'Unable to load preview', reconnect: false })
        }
        onRetry={retry}
        onOpenFile={(pathText) => {
          const href = previewParams && mobileMarkdownFileLink(previewParams, pathText)
          if (href) {
            router.push(href)
          } else {
            Alert.alert('Unable to open file', 'Choose a file inside this workspace.')
          }
        }}
      />
      <ConfirmModal
        visible={confirmingDiscard}
        title="Discard changes?"
        message={
          saving
            ? 'The save in progress may not finish. Unsaved edits will be lost.'
            : 'Unsaved edits will be lost.'
        }
        confirmLabel="Discard"
        cancelLabel="Stay"
        destructive
        onConfirm={() => {
          editDraft.discard()
          discard()
        }}
        onCancel={stay}
      />
    </View>
  )
}

function saveErrorMessageFromPreviewResult(result: MobileFilePreviewResult): string {
  return result.status === 'error' || result.status === 'waiting'
    ? result.message
    : 'Unable to save file'
}
