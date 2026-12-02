import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { issuesClientTarget } from '@/store/slices/issues'
import {
  IssuesRpcError,
  issuesDecisionsCreate,
  issuesDecisionsList,
  issuesDecisionsUpdate,
  type IssueTarget
} from '@/runtime/runtime-issues-client'
import type { DecisionRecord } from '../../../../shared/issues/issue-types'
import { decisionStatusBadgeVariant, decisionStatusLabel } from './decision-display'
import { DecisionDetail, type DecisionPatch } from './DecisionDetail'
import type { TextSaveOutcome } from './IssueEditableText'

type DecisionsViewProps = {
  target: IssueTarget
  environmentId: string | undefined
  revision: number
  readOnly: boolean
  onOpenIssue: (issueId: string) => void
}

function NewDecisionButton({
  disabled,
  onCreate
}: {
  disabled: boolean
  onCreate: (title: string) => Promise<void>
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [error, setError] = useState<string | null>(null)
  const trimmed = title.trim()

  const submit = async (): Promise<void> => {
    if (!trimmed) {
      return
    }
    try {
      await onCreate(trimmed)
      setTitle('')
      setError(null)
      setOpen(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" disabled={disabled}>
          {translate('issues.decisions.new', 'New decision')}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <Input
            autoFocus
            value={title}
            maxLength={300}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={translate('issues.decisions.newTitlePlaceholder', 'Decision title')}
            aria-label={translate('issues.decisions.title', 'Decision title')}
          />
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
          <Button type="submit" size="sm" disabled={!trimmed}>
            {translate('issues.decisions.create', 'Create')}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  )
}

/** The project's decision log: a list beside the selected decision's editable detail. */
export function DecisionsView({
  target,
  environmentId,
  revision,
  readOnly,
  onOpenIssue
}: DecisionsViewProps): React.JSX.Element {
  const [decisions, setDecisions] = useState<DecisionRecord[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const generation = useRef(0)
  const { workspace, project, group } = target

  const load = useCallback(async (): Promise<DecisionRecord[] | null> => {
    const requestGeneration = ++generation.current
    try {
      const list = await issuesDecisionsList(issuesClientTarget(environmentId), {
        target: { workspace, project, group }
      })
      if (requestGeneration !== generation.current) {
        return null
      }
      setDecisions(list)
      setLoadError(null)
      return list
    } catch (cause) {
      if (requestGeneration === generation.current) {
        setLoadError(cause instanceof Error ? cause.message : String(cause))
      }
      return null
    }
  }, [workspace, project, group, environmentId])

  useEffect(() => {
    void load()
  }, [load, revision])

  const selected = useMemo(
    () => decisions?.find((decision) => decision.id === selectedId) ?? decisions?.[0] ?? null,
    [decisions, selectedId]
  )

  const save = async (patch: DecisionPatch, baseRevision: number): Promise<TextSaveOutcome> => {
    if (!selected) {
      return {
        kind: 'error',
        message: translate('issues.decisions.noneSelected', 'No decision selected')
      }
    }
    setNotice(null)
    try {
      const result = await issuesDecisionsUpdate(issuesClientTarget(environmentId), {
        id: selected.id,
        target,
        ifRevision: baseRevision,
        ...patch
      })
      setDecisions(
        (current) =>
          current?.map((decision) =>
            decision.uid === result.decision.uid ? result.decision : decision
          ) ?? current
      )
      return { kind: 'saved' }
    } catch (cause) {
      if (cause instanceof IssuesRpcError && cause.code === 'conflict') {
        setNotice(
          translate(
            'issues.decisions.conflict',
            'This decision changed elsewhere, so your edit was not saved. Showing the latest version.'
          )
        )
        await load()
        return { kind: 'conflict' }
      }
      const message = cause instanceof Error ? cause.message : String(cause)
      setNotice(message)
      return { kind: 'error', message }
    }
  }

  const create = async (title: string): Promise<void> => {
    const result = await issuesDecisionsCreate(issuesClientTarget(environmentId), {
      target,
      title
    })
    setSelectedId(result.decision.id)
    await load()
  }

  if (!decisions) {
    return (
      <p className="p-6 text-sm text-muted-foreground">
        {loadError ?? translate('issues.decisions.loading', 'Loading decisions…')}
      </p>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
        <h1 className="text-sm font-semibold">
          {translate('issues.decisions.heading', 'Decisions')}
        </h1>
        <div className="ml-auto">
          <NewDecisionButton disabled={readOnly} onCreate={create} />
        </div>
      </div>
      {decisions.length === 0 ? (
        <div className="mx-auto flex max-w-sm flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <h2 className="text-base font-semibold">
            {translate('issues.decisions.emptyTitle', 'No decisions recorded')}
          </h2>
          <p className="text-sm text-muted-foreground">
            {translate(
              'issues.decisions.emptyBody',
              'Agents and you can record a decision with its context and consequences. They stay out of issue lists and triage.'
            )}
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <ul
            aria-label={translate('issues.decisions.list', 'Decisions')}
            className="flex w-80 shrink-0 flex-col overflow-y-auto border-r border-border scrollbar-sleek"
          >
            {decisions.map((decision) => (
              <li key={decision.uid}>
                <button
                  type="button"
                  aria-current={decision.uid === selected?.uid ? 'true' : undefined}
                  onClick={() => {
                    setSelectedId(decision.id)
                    setNotice(null)
                  }}
                  className={cn(
                    'flex h-8 w-full items-center gap-2 px-3 text-left text-[13px] outline-none hover:bg-accent focus-visible:bg-accent',
                    decision.uid === selected?.uid && 'bg-accent'
                  )}
                >
                  <span className="font-mono text-xs text-muted-foreground">{decision.id}</span>
                  <span className="min-w-0 flex-1 truncate">{decision.title}</span>
                  <Badge variant={decisionStatusBadgeVariant(decision.status)}>
                    {decisionStatusLabel(decision.status)}
                  </Badge>
                </button>
              </li>
            ))}
          </ul>
          {selected ? (
            <DecisionDetail
              decision={selected}
              others={decisions.filter((decision) => decision.uid !== selected.uid)}
              readOnly={readOnly}
              notice={notice}
              onSave={save}
              onSelectDecision={setSelectedId}
              onOpenIssue={onOpenIssue}
            />
          ) : null}
        </div>
      )}
    </div>
  )
}
