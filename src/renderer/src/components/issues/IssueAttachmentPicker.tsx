import { useEffect, useRef, useState, type ClipboardEvent } from 'react'
import { Paperclip, X } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import { issueFileSelectionError } from '@/runtime/runtime-issue-attachments'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { ISSUES_ATTACHMENTS_RUNTIME_CAPABILITY } from '../../../../shared/issues/issue-attachments'

export function useIssueAttachmentSupport(environmentId: string | undefined): boolean {
  const [supported, setSupported] = useState<string | null>(null)
  useEffect(() => {
    if (!environmentId) {
      return
    }
    let active = true
    void runtimeEnvironmentSupportsCapability(
      environmentId,
      ISSUES_ATTACHMENTS_RUNTIME_CAPABILITY
    ).then(
      (available) => {
        if (active) {
          setSupported(available ? environmentId : null)
        }
      },
      () => {
        if (active) {
          setSupported(null)
        }
      }
    )
    return () => {
      active = false
    }
  }, [environmentId])
  return !environmentId || supported === environmentId
}

export function pastedIssueFiles(event: ClipboardEvent): File[] {
  const { files } = event.clipboardData
  if (files.length === 0) {
    return []
  }
  if (!event.clipboardData.getData('text/plain')) {
    event.preventDefault()
  }
  return Array.from(files)
}

export function issueAttachmentSelectionMessage(
  files: readonly File[],
  totalCount: number
): string | null {
  switch (issueFileSelectionError(files, totalCount)) {
    case 'size':
      return translate('issues.attachments.sizeLimit', 'Each attachment must be 24 MB or smaller.')
    case 'count':
      return translate('issues.attachments.countLimit', 'An issue can have up to 12 attachments.')
    case null:
      return null
  }
}

export function IssueAttachmentPicker({
  disabled,
  onFiles
}: {
  disabled: boolean
  onFiles: (files: File[]) => void
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => fileInput.current?.click()}
      >
        <Paperclip />
        {translate('issues.attachments.add', 'Attach files')}
      </Button>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const input = event.currentTarget
          const files = Array.from(input.files ?? [])
          input.value = ''
          if (files.length > 0) {
            onFiles(files)
          }
        }}
      />
    </>
  )
}

export function IssueAttachmentDraft({
  files,
  disabled,
  onRemove
}: {
  files: readonly File[]
  disabled: boolean
  onRemove: (index: number) => void
}) {
  return (
    <ul
      className="flex flex-wrap gap-2"
      aria-label={translate('issues.attachments.title', 'Attachments')}
    >
      {files.map((file, index) => (
        <li
          key={`${index}:${file.name}`}
          className="flex max-w-full items-center gap-1 rounded-md border border-border pl-2 text-xs"
        >
          <span className="truncate">{file.name}</span>
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={disabled}
            onClick={() => onRemove(index)}
            aria-label={translate('issues.attachments.remove', 'Remove {{name}}', {
              name: file.name
            })}
          >
            <X />
          </Button>
        </li>
      ))}
    </ul>
  )
}
