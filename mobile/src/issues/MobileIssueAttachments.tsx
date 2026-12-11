import { useEffect, useRef, useState } from 'react'
import { Image, Text, View } from 'react-native'
import { base64DecodedByteLength } from '../../../src/shared/agent-session-attachments'
import {
  ISSUE_ATTACHMENT_CHUNK_BASE64_CHARS,
  ISSUE_ATTACHMENT_MAX_BYTES,
  ISSUE_ATTACHMENT_MAX_PER_ISSUE,
  issueAttachmentRasterMime,
  readIssueAttachmentBytes,
  type IssueAttachment
} from '../../../src/shared/issues/issue-attachments'
import { useNativeVerbs } from '../mobile-web-shell/bridge/use-native-verbs'
import { useClipboardReader } from '../platform/clipboard'
import { useMediaPicker } from '../platform/media-picker'
import type { RpcClient } from '../transport/rpc-client'
import { runRpcOperation } from '../transport/rpc-operation'
import { MobileIssueButton } from './MobileIssueButton'
import {
  mobileIssueAttachmentAbort,
  mobileIssueAttachmentAppend,
  mobileIssueAttachmentCommit,
  mobileIssueAttachmentRead,
  mobileIssueAttachmentStart
} from './mobile-issues-operations'
import { issueStyles as styles } from './mobile-issues-styles'

const NO_FILES: readonly IssueAttachment[] = []

type PickedFile = { name: string; byteLength: number; base64: string }

export function MobileIssueAttachments({
  client,
  project,
  id,
  attachments = NO_FILES,
  connected,
  refresh
}: {
  client: RpcClient
  project: string
  id: string
  attachments?: readonly IssueAttachment[]
  connected: boolean
  refresh: () => void
}) {
  const { canPickMedia } = useNativeVerbs()
  const clipboard = useClipboardReader()
  const picker = useMediaPicker()
  const active = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<{ url: string; name: string } | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => (preview ? () => URL.revokeObjectURL(preview.url) : undefined), [preview])

  const target = { project }
  async function run(task: (ensureCurrent: () => void) => Promise<void>) {
    if (active.current || !connected) {
      return
    }
    const controller = new AbortController()
    const generation = client.getGeneration?.()
    const ensureCurrent = () => {
      controller.signal.throwIfAborted()
      if (client.getState() !== 'connected' || client.getGeneration?.() !== generation) {
        throw new Error('The connection changed. Try the attachment again.')
      }
    }
    active.current = controller
    setBusy(true)
    setError('')
    try {
      await task(ensureCurrent)
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      active.current = null
      if (!controller.signal.aborted) {
        setBusy(false)
      }
    }
  }

  function attach(picked: () => AsyncIterable<PickedFile>) {
    void run(async (ensureCurrent) => {
      const attachmentIds: string[] = []
      let committed = false
      try {
        for await (const file of picked()) {
          ensureCurrent()
          if (
            file.byteLength > ISSUE_ATTACHMENT_MAX_BYTES ||
            attachments.length + attachmentIds.length >= ISSUE_ATTACHMENT_MAX_PER_ISSUE
          ) {
            throw new Error('An issue can have up to 12 attachments, 24 MB each.')
          }
          const attachment = await runRpcOperation(client, mobileIssueAttachmentStart, {
            target,
            name: file.name,
            byteLength: file.byteLength
          })
          attachmentIds.push(attachment.id)
          for (
            let start = 0;
            start < file.base64.length;
            start += ISSUE_ATTACHMENT_CHUNK_BASE64_CHARS
          ) {
            ensureCurrent()
            await runRpcOperation(client, mobileIssueAttachmentAppend, {
              attachmentId: attachment.id,
              offset: (start / 4) * 3,
              contentBase64: file.base64.slice(start, start + ISSUE_ATTACHMENT_CHUNK_BASE64_CHARS)
            })
          }
        }
        ensureCurrent()
        if (attachmentIds.length > 0) {
          await runRpcOperation(client, mobileIssueAttachmentCommit, { id, target, attachmentIds })
          committed = true
          refresh()
        }
      } finally {
        if (!committed) {
          for (const attachmentId of attachmentIds) {
            void runRpcOperation(client, mobileIssueAttachmentAbort, { attachmentId }).catch(
              () => undefined
            )
          }
        }
      }
    })
  }

  function showImage(attachment: IssueAttachment, mime: string) {
    void run(async (ensureCurrent) => {
      const bytes = await readIssueAttachmentBytes(attachment.byteLength, (offset) => {
        ensureCurrent()
        return runRpcOperation(client, mobileIssueAttachmentRead, {
          id,
          target,
          attachmentId: attachment.id,
          offset
        })
      })
      ensureCurrent()
      setPreview({
        url: URL.createObjectURL(new Blob([bytes], { type: mime })),
        name: attachment.name
      })
    })
  }

  if (!canPickMedia && attachments.length === 0) {
    return null
  }
  const disabled = busy || !connected
  return (
    <View style={styles.card}>
      <Text style={styles.section}>Attachments</Text>
      {attachments.map((file) => {
        const mime = issueAttachmentRasterMime(file.name)
        return (
          <View key={file.id} style={styles.actions}>
            <Text style={styles.title}>{file.name}</Text>
            {mime ? (
              <MobileIssueButton
                label="Preview"
                disabled={disabled}
                onPress={() => showImage(file, mime)}
              />
            ) : null}
          </View>
        )
      })}
      {preview ? (
        <View>
          <Image
            source={{ uri: preview.url }}
            accessibilityLabel={preview.name}
            resizeMode="contain"
            style={styles.attachmentImage}
          />
          <MobileIssueButton label="Close preview" onPress={() => setPreview(null)} />
        </View>
      ) : null}
      {canPickMedia ? (
        <View style={styles.actions}>
          <MobileIssueButton
            label="Attach files"
            disabled={disabled}
            onPress={() => attach(picker.pickFiles)}
          />
          <MobileIssueButton
            label="Paste image"
            disabled={disabled}
            onPress={() =>
              attach(async function* () {
                const image = await clipboard.readImage()
                if (image) {
                  yield {
                    name: 'Pasted image.png',
                    base64: image.data,
                    byteLength: base64DecodedByteLength(image.data)
                  }
                }
              })
            }
          />
        </View>
      ) : null}
      {busy ? <Text style={styles.meta}>Transferring files…</Text> : null}
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  )
}
