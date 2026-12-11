import { useEffect, useRef, useState } from 'react'
import { Download, FileImage, X } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import {
  addFilesToIssue,
  readIssueFile,
  removeFileFromIssue
} from '@/runtime/runtime-issue-attachments'
import { issuesClientTarget } from '@/store/slices/issues'
import {
  issueAttachmentRasterMime,
  type IssueAttachment
} from '../../../../shared/issues/issue-attachments'
import type { IssueRecord } from '../../../../shared/issues/issue-types'
import {
  IssueAttachmentPicker,
  issueAttachmentSelectionMessage,
  pastedIssueFiles,
  useIssueAttachmentSupport
} from './IssueAttachmentPicker'

const NO_ATTACHMENTS: readonly IssueAttachment[] = []

export function IssueAttachments({
  issue,
  attachments = NO_ATTACHMENTS,
  environmentId,
  readOnly
}: {
  issue: IssueRecord
  attachments?: readonly IssueAttachment[]
  environmentId: string | undefined
  readOnly: boolean
}) {
  const supported = useIssueAttachmentSupport(environmentId)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<{ url: string; name: string; id: string } | null>(null)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => (preview ? () => URL.revokeObjectURL(preview.url) : undefined), [preview])
  if (!supported) {
    return null
  }
  const target = { project: issue.projectKey }
  const ref = { id: issue.id, target }
  const client = issuesClientTarget(environmentId)

  async function run(task: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (active.current) {
      return
    }
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError(null)
    try {
      await task(controller.signal)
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

  function attach(files: File[]): void {
    const problem = issueAttachmentSelectionMessage(files, attachments.length + files.length)
    if (problem) {
      setError(problem)
    } else if (files.length > 0) {
      void run(async (signal) => {
        await addFilesToIssue(client, target, issue.id, files, signal)
      })
    }
  }

  function saveOrPreview(attachment: IssueAttachment, mime: string | undefined): void {
    void run(async (signal) => {
      const blob = await readIssueFile(
        client,
        ref,
        attachment,
        mime ?? 'application/octet-stream',
        signal
      )
      signal.throwIfAborted()
      const url = URL.createObjectURL(blob)
      if (mime) {
        setPreview({ url, name: attachment.name, id: attachment.id })
        return
      }
      const link = document.createElement('a')
      link.href = url
      link.download = attachment.name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 5_000)
    })
  }

  if (readOnly && attachments.length === 0) {
    return null
  }
  return (
    <section
      className="flex flex-col gap-2"
      aria-label={translate('issues.attachments.title', 'Attachments')}
    >
      <h2 className="text-xs font-semibold text-muted-foreground">
        {translate('issues.attachments.title', 'Attachments')}
      </h2>
      {!readOnly ? (
        <div
          className="flex flex-wrap items-center gap-2"
          onPaste={(event) => {
            if (!busy) {
              attach(pastedIssueFiles(event))
            }
          }}
        >
          <IssueAttachmentPicker disabled={busy} onFiles={attach} />
          <span className="text-xs text-muted-foreground">
            {busy
              ? translate('issues.attachments.working', 'Transferring files…')
              : translate('issues.attachments.paste', 'Or focus Attach files and paste.')}
          </span>
        </div>
      ) : null}
      {attachments.length ? (
        <ul className="flex flex-col gap-1">
          {attachments.map((attachment) => {
            const mime = issueAttachmentRasterMime(attachment.name)
            return (
              <li
                key={attachment.id}
                className="flex min-w-0 items-center gap-1 rounded-md border border-border px-2 py-1"
              >
                <span className="min-w-0 flex-1 truncate text-sm">{attachment.name}</span>
                {mime ? (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={busy}
                    onClick={() => saveOrPreview(attachment, mime)}
                    aria-label={translate('issues.attachments.preview', 'Preview {{name}}', {
                      name: attachment.name
                    })}
                  >
                    <FileImage />
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  size="icon-xs"
                  disabled={busy}
                  onClick={() => saveOrPreview(attachment, undefined)}
                  aria-label={translate('issues.attachments.download', 'Download {{name}}', {
                    name: attachment.name
                  })}
                >
                  <Download />
                </Button>
                {!readOnly ? (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={busy}
                    onClick={() =>
                      void run(async (signal) => {
                        await removeFileFromIssue(client, ref, attachment.id, signal)
                        if (preview?.id === attachment.id) {
                          setPreview(null)
                        }
                      })
                    }
                    aria-label={translate('issues.attachments.remove', 'Remove {{name}}', {
                      name: attachment.name
                    })}
                  >
                    <X />
                  </Button>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}
      {preview ? (
        <div className="flex flex-col items-start gap-1">
          <img
            className="max-h-64 max-w-full rounded-md object-contain"
            src={preview.url}
            alt={preview.name}
          />
          <Button variant="ghost" size="xs" onClick={() => setPreview(null)}>
            {translate('issues.attachments.closePreview', 'Close preview')}
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  )
}
