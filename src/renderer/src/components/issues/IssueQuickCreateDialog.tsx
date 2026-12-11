import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, X } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Textarea } from '@/components/ui/textarea'
import { ImeInput } from '@/lib/ime-text-field'
import { issuesClientTarget, issuesTargetKey } from '@/store/slices/issues'
import { issuesCreate } from '@/runtime/runtime-issues-client'
import { createIssueWithFiles } from '@/runtime/runtime-issue-attachments'
import type { IssueCreateInput } from '../../../../shared/rpc-contract/issues-params'
import { issuesLookDuplicate } from '../../../../shared/issues/issue-similarity'
import {
  ISSUE_KINDS,
  ISSUE_PRIORITIES,
  isIssueClosed,
  issueLabelColorForName,
  type IssueKind,
  type IssuePriority,
  type IssueRecord
} from '../../../../shared/issues/issue-types'
import {
  IssueKindIcon,
  IssuePriorityIcon,
  issueKindLabel,
  issuePriorityLabel,
  issueStatusLabel
} from './issue-display'
import { IssueLabelsPicker } from './IssueLabelsPicker'
import {
  IssueAttachmentDraft,
  IssueAttachmentPicker,
  issueAttachmentSelectionMessage,
  pastedIssueFiles,
  useIssueAttachmentSupport
} from './IssueAttachmentPicker'
import {
  activeEditorIssueLocation,
  useIssueDialogTarget,
  type IssueDialogTarget
} from './use-issue-quick-create-target'

const SIMILAR_DEBOUNCE_MS = 300
const MIN_SIMILAR_TITLE_LENGTH = 3
const RECENTLY_CLOSED_MS = 30 * 86_400_000

function parseLocation(value: string): { path: string; line?: number } {
  const colon = value.lastIndexOf(':')
  const line = colon > 0 ? Number(value.slice(colon + 1)) : Number.NaN
  return Number.isInteger(line) && line > 0
    ? { path: value.slice(0, colon), line }
    : { path: value }
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(timer)
  }, [value, delayMs])
  return debounced
}

type QuickCreateFormProps = {
  dialogTarget: IssueDialogTarget
  requestedLocation: string | undefined
  onClose: () => void
}

function QuickCreateForm({
  dialogTarget,
  requestedLocation,
  onClose
}: QuickCreateFormProps): React.JSX.Element {
  const retainIssuesTarget = useAppStore((state) => state.retainIssuesTarget)
  const selectIssue = useAppStore((state) => state.selectIssue)
  const openIssuesPage = useAppStore((state) => state.openIssuesPage)
  const { target, environmentId } = dialogTarget
  const { workspace, project, group } = target
  const key = issuesTargetKey(environmentId, { workspace, project, group })
  const targetState = useAppStore((state) => state.issuesTargets[key])
  const [title, setTitle] = useState('')
  const [kind, setKind] = useState<IssueKind>('bug')
  const [priority, setPriority] = useState<IssuePriority>('medium')
  const [labels, setLabels] = useState<string[]>([])
  const [location, setLocation] = useState<string | undefined>(
    () => requestedLocation ?? activeEditorIssueLocation(useAppStore.getState(), target)
  )
  const [description, setDescription] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const attachmentSupport = useIssueAttachmentSupport(environmentId)
  const activeSubmission = useRef<AbortController | null>(null)
  useEffect(() => () => activeSubmission.current?.abort(), [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [openedAt] = useState(() => Date.now())
  const debouncedTitle = useDebouncedValue(title.trim(), SIMILAR_DEBOUNCE_MS)

  useEffect(() => {
    const retained = retainIssuesTarget({ workspace, project, group }, environmentId, 'full')
    return retained.release
  }, [retainIssuesTarget, workspace, project, group, environmentId])

  const similar = useMemo((): IssueRecord | null => {
    if (debouncedTitle.length < MIN_SIMILAR_TITLE_LENGTH || !targetState) {
      return null
    }
    const candidate = {
      title: debouncedTitle,
      location: location ? parseLocation(location) : null
    }
    return (
      targetState.issues.find(
        (issue) =>
          (!isIssueClosed(issue.status) || openedAt - issue.updatedAt <= RECENTLY_CLOSED_MS) &&
          issuesLookDuplicate(candidate, issue)
      ) ?? null
    )
  }, [debouncedTitle, location, targetState, openedAt])

  const labelObjects = labels.map((name) => ({
    name,
    color:
      targetState?.labels.find((label) => label.name.toLowerCase() === name.toLowerCase())?.color ??
      issueLabelColorForName(name)
  }))
  const trimmedTitle = title.trim()

  const addFiles = (next: File[]): void => {
    if (next.length === 0 || activeSubmission.current) {
      return
    }
    const problem = issueAttachmentSelectionMessage(next, files.length + next.length)
    setError(problem)
    if (!problem) {
      setFiles([...files, ...next])
    }
  }

  const submit = async (): Promise<void> => {
    if (!trimmedTitle || activeSubmission.current) {
      return
    }
    const controller = new AbortController()
    activeSubmission.current = controller
    setBusy(true)
    setError(null)
    try {
      const input: IssueCreateInput = {
        target: { workspace, project, group },
        kind,
        title: trimmedTitle,
        priority,
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(labels.length > 0 ? { labels } : {}),
        ...(location ? { location } : {})
      }
      const client = issuesClientTarget(environmentId)
      const result =
        files.length > 0
          ? await createIssueWithFiles(client, input, files, controller.signal)
          : await issuesCreate(client, input)
      if (controller.signal.aborted) {
        return
      }
      if (result.kind === 'duplicates') {
        setError(
          translate(
            'issues.quickCreate.duplicates',
            'This looks like an existing issue; open it instead.'
          )
        )
        return
      }
      onClose()
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      activeSubmission.current = null
      if (!controller.signal.aborted) {
        setBusy(false)
      }
    }
  }

  const openSimilar = (issue: IssueRecord): void => {
    selectIssue(key, issue.id)
    openIssuesPage({ target, environmentId })
    onClose()
  }

  return (
    <div
      className="contents"
      onPaste={(event) => {
        if (attachmentSupport && !busy) {
          addFiles(pastedIssueFiles(event))
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>{translate('issues.quickCreate.title', 'New issue')}</DialogTitle>
        <DialogDescription className="sr-only">
          {translate(
            'issues.quickCreate.description',
            'File an issue in one line. It starts in Backlog.'
          )}
        </DialogDescription>
      </DialogHeader>
      <ImeInput
        autoFocus
        value={title}
        maxLength={300}
        placeholder={translate('issues.quickCreate.titlePlaceholder', 'Issue title')}
        aria-label={translate('issues.quickCreate.titleLabel', 'Issue title')}
        className="w-full bg-transparent text-base font-semibold outline-none placeholder:text-muted-foreground"
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            void submit()
          }
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="xs">
              <IssueKindIcon kind={kind} />
              {issueKindLabel(kind)}
              <ChevronDown className="text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup
              value={kind}
              onValueChange={(value) => {
                const next = ISSUE_KINDS.find((candidate) => candidate === value)
                if (next) {
                  setKind(next)
                }
              }}
            >
              {ISSUE_KINDS.map((candidate) => (
                <DropdownMenuRadioItem key={candidate} value={candidate}>
                  {issueKindLabel(candidate)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="xs">
              <IssuePriorityIcon priority={priority} />
              {issuePriorityLabel(priority)}
              <ChevronDown className="text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup
              value={priority}
              onValueChange={(value) => {
                const next = ISSUE_PRIORITIES.find((candidate) => candidate === value)
                if (next) {
                  setPriority(next)
                }
              }}
            >
              {ISSUE_PRIORITIES.map((candidate) => (
                <DropdownMenuRadioItem key={candidate} value={candidate}>
                  {issuePriorityLabel(candidate)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <IssueLabelsPicker
          selected={labelObjects}
          catalog={targetState?.labels ?? []}
          disabled={false}
          onChange={setLabels}
        />
      </div>
      {location ? (
        <div className="flex items-center gap-1">
          <span className="min-w-0 truncate rounded-md border border-border px-2 py-0.5 font-mono text-xs text-muted-foreground">
            {location}
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={translate('issues.quickCreate.removeLocation', 'Remove location')}
            onClick={() => setLocation(undefined)}
          >
            <X />
          </Button>
        </div>
      ) : null}
      <Textarea
        value={description}
        rows={3}
        placeholder={translate(
          'issues.quickCreate.descriptionPlaceholder',
          'Description (optional)'
        )}
        aria-label={translate('issues.quickCreate.descriptionLabel', 'Description')}
        onChange={(event) => setDescription(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            void submit()
          }
        }}
      />
      {attachmentSupport ? (
        <div className="flex flex-col items-start gap-2">
          <div className="flex items-center gap-2">
            <IssueAttachmentPicker disabled={busy} onFiles={addFiles} />
            {busy && files.length > 0 ? (
              <span className="text-xs text-muted-foreground">
                {translate('issues.attachments.working', 'Transferring files…')}
              </span>
            ) : null}
          </div>
          {files.length ? (
            <IssueAttachmentDraft
              files={files}
              disabled={busy}
              onRemove={(index) => setFiles(files.filter((_, current) => index !== current))}
            />
          ) : null}
        </div>
      ) : null}
      {similar ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-card p-2 text-[13px]">
          <span className="min-w-0 flex-1">
            {translate('issues.quickCreate.similar', 'Similar: {{id}} “{{title}}” ({{status}}).', {
              id: similar.id,
              title: similar.title,
              status: issueStatusLabel(similar.status)
            })}
          </span>
          <Button variant="ghost" size="xs" disabled={busy} onClick={() => openSimilar(similar)}>
            {translate('issues.quickCreate.openSimilar', 'Open it')}
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">
          {translate('issues.quickCreate.startsInBacklog', 'Starts in Backlog')}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" onClick={onClose}>
            {translate('issues.quickCreate.cancel', 'Cancel')}
          </Button>
          <Button disabled={!trimmedTitle || busy} onClick={() => void submit()}>
            {translate('issues.quickCreate.create', 'Create')}
          </Button>
        </div>
      </div>
    </div>
  )
}

/** Files an issue in one line from anywhere; open while `requestIssueQuickCreate` has a request. */
export function IssueQuickCreateDialog(): React.JSX.Element | null {
  const request = useAppStore((state) => state.issueQuickCreateRequest)
  const dismiss = useAppStore((state) => state.dismissIssueQuickCreate)
  const dialogTarget = useIssueDialogTarget(request?.targetKey ?? null)
  const open = request !== null
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : dismiss())}>
      {request ? (
        <DialogContent className="sm:max-w-xl">
          {dialogTarget ? (
            <QuickCreateForm
              dialogTarget={dialogTarget}
              requestedLocation={request.location}
              onClose={dismiss}
            />
          ) : (
            <DialogHeader>
              <DialogTitle>{translate('issues.quickCreate.title', 'New issue')}</DialogTitle>
              <DialogDescription>
                {translate(
                  'issues.quickCreate.noTarget',
                  'Open a workspace, or a project in Issues, to file an issue.'
                )}
              </DialogDescription>
            </DialogHeader>
          )}
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
