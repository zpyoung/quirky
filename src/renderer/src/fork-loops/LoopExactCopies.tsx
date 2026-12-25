import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { translate } from '@/i18n/i18n'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import type { HandoffResourceRef } from '../../../packages/plugin-sdk/handoff'
import {
  chosenCopy,
  exactCopyKey,
  readExactCopies,
  type ExactCopyListing,
  type ListedExactCopy
} from './loop-exact-copies'
import { loopTimeText } from './loop-time-text'

type CopyRow = { ref: HandoffResourceRef; name: string; detail: string }

function placeText({ kind, workspace, uncommitted }: ListedExactCopy['origin']): string {
  switch (kind) {
    case 'snippet':
      return translate('fork.loops.handoff.copies.snippet', 'Text snippet')
    case 'chat':
      return translate('fork.loops.handoff.copies.chat', 'Part of a chat')
    case 'artifact':
      return translate('fork.loops.handoff.copies.artifact', 'Artifact')
    case 'record':
      return translate('fork.loops.handoff.copies.record', 'Saved record')
  }
  const place =
    workspace ?? translate('fork.loops.handoff.copies.workspaceGone', 'a workspace that is gone')
  if (uncommitted === null) {
    return translate('fork.loops.handoff.copies.files', 'Files in {{place}}', { place })
  }
  return uncommitted
    ? translate(
        'fork.loops.handoff.copies.filesChanged',
        'Working files in {{place}}, different from the last commit',
        { place }
      )
    : translate(
        'fork.loops.handoff.copies.filesCommitted',
        'Working files in {{place}}, same as the last commit',
        { place }
      )
}

function originText({ origin, capturedAt }: ListedExactCopy): string {
  const { lines } = origin
  return [
    lines === null
      ? null
      : lines.start === lines.end
        ? translate('fork.loops.handoff.copies.line', 'Line {{line}}', { line: lines.start })
        : translate('fork.loops.handoff.copies.lines', 'Lines {{start}}–{{end}}', lines),
    placeText(origin),
    translate('fork.loops.handoff.copies.copied', 'Copied {{time}}', {
      time: loopTimeText(capturedAt)
    })
  ]
    .filter((part) => part !== null)
    .join(' · ')
}

/** Why there is nothing to choose, or null when the list says it all. */
function listingText(listing: ExactCopyListing | null): string | null {
  switch (listing?.status) {
    case undefined:
      return translate('fork.loops.handoff.copies.loading', 'Looking for exact copies…')
    case 'ready':
      return listing.copies.length > 0
        ? null
        : translate(
            'fork.loops.handoff.copies.none',
            'No exact copies yet. Save one from Project Resources.'
          )
    case 'off':
      return translate(
        'fork.loops.handoff.copies.off',
        'Turn on Project Resources to choose exact copies.'
      )
    case 'too-old':
      return translate(
        'fork.loops.handoff.copies.tooOld',
        'Update Project Resources to choose exact copies.'
      )
    case 'not-allowed':
      return translate(
        'fork.loops.handoff.copies.notAllowed',
        'Choose this project for Project Resources in Settings to choose exact copies.'
      )
    case 'failed':
      return translate('fork.loops.handoff.copies.failed', 'Could not read the exact copies.')
  }
}

function ExactCopyRow({
  id,
  row: { ref, name, detail },
  chosen,
  onToggle,
  onRequire
}: {
  id: string
  row: CopyRow
  chosen: HandoffResourceRef | undefined
  onToggle: (ref: HandoffResourceRef, checked: boolean) => void
  onRequire: (ref: HandoffResourceRef, required: boolean) => void
}): React.JSX.Element {
  const required = translate('fork.loops.handoff.copies.required', 'Required')
  return (
    <li className="flex items-start gap-2">
      <Checkbox
        id={id}
        aria-describedby={`${id}-detail`}
        checked={chosen !== undefined}
        onCheckedChange={(checked) => onToggle(ref, checked === true)}
      />
      <div className="min-w-0 space-y-1">
        <Label htmlFor={id} className="block break-words">
          <span className="leading-snug">{name}</span>
        </Label>
        <p id={`${id}-detail`} className="text-xs break-words text-muted-foreground">
          {detail}
        </p>
        {chosen ? (
          <div className="flex items-center gap-2">
            <Checkbox
              id={`${id}-required`}
              aria-label={`${required}: ${name}`}
              aria-describedby={`${id}-detail`}
              checked={chosen.required}
              onCheckedChange={(checked) => onRequire(ref, checked === true)}
            />
            <Label htmlFor={`${id}-required`}>{required}</Label>
          </div>
        ) : null}
      </div>
    </li>
  )
}

function useExactCopies(workspace: string): {
  listing: ExactCopyListing | null
  retry: () => void
} {
  const [listing, setListing] = useState<ExactCopyListing | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let cancelled = false
    void readExactCopies(workspace).then((next) => {
      if (!cancelled) {
        setListing(next)
      }
    })
    return () => {
      cancelled = true
    }
  }, [workspace, attempt])
  return { listing, retry: () => setAttempt((count) => count + 1) }
}

type ExactCopiesProps = {
  chosen: readonly HandoffResourceRef[]
  onChange: (chosen: HandoffResourceRef[]) => void
  idPrefix: string
}

function ExactCopyChecklist({
  chosen,
  workspace,
  onChange,
  idPrefix
}: ExactCopiesProps & { workspace: string }): React.JSX.Element {
  // rows that were chosen before stay in place when unticked, so focus does too
  const [openedWith] = useState(chosen)
  const { listing, retry } = useExactCopies(workspace)
  const listRef = useRef<HTMLDivElement>(null)
  const copies = listing?.status === 'ready' ? listing.copies : []
  const listed = new Map(copies.map((copy) => [exactCopyKey(chosenCopy(copy)), copy]))
  const chosenByKey = new Map(chosen.map((ref) => [exactCopyKey(ref), ref]))
  // ticking a copy again must not make one required that the person had made optional
  const [lastRequired, setLastRequired] = useState(
    () => new Map(chosen.map((ref) => [exactCopyKey(ref), ref.required]))
  )
  const isAsked = listing !== null && listing.status !== 'failed'
  const rows: CopyRow[] = [
    ...openedWith.flatMap((ref, index) =>
      listed.has(exactCopyKey(ref))
        ? []
        : [
            {
              ref,
              name: translate('fork.loops.handoff.copies.numbered', 'Exact copy {{number}}', {
                number: index + 1
              }),
              detail: isAsked
                ? translate('fork.loops.handoff.copies.unavailable', 'Not available')
                : ''
            }
          ]
    ),
    ...copies.map((copy) => ({
      ref: chosenCopy(copy),
      name: copy.label,
      detail: originText(copy)
    }))
  ]
  const text = listingText(listing)
  const characters = [...chosenByKey.keys()].reduce(
    (sum, key) => sum + (listed.get(key)?.characters ?? 0),
    0
  )
  const toggle = (ref: HandoffResourceRef, checked: boolean): void => {
    const others = chosen.filter((one) => exactCopyKey(one) !== exactCopyKey(ref))
    const required = lastRequired.get(exactCopyKey(ref)) ?? ref.required
    onChange(checked ? [...others, { ...ref, required }] : others)
  }
  const setRequired = (ref: HandoffResourceRef, required: boolean): void => {
    setLastRequired((earlier) => new Map(earlier).set(exactCopyKey(ref), required))
    onChange(
      chosen.map((one) => (exactCopyKey(one) === exactCopyKey(ref) ? { ...one, required } : one))
    )
  }

  return (
    <div ref={listRef} tabIndex={-1} className="space-y-2 outline-none">
      {rows.length > 0 ? (
        <ul className="-mx-1 scrollbar-sleek max-h-80 space-y-3 overflow-y-auto p-1">
          {rows.map((row, index) => {
            const key = exactCopyKey(row.ref)
            return (
              <ExactCopyRow
                key={key}
                id={`${idPrefix}-exact-copy-${index}`}
                row={row}
                chosen={chosenByKey.get(key)}
                onToggle={toggle}
                onRequire={setRequired}
              />
            )
          })}
        </ul>
      ) : null}
      <p role="status" className="text-xs text-muted-foreground empty:hidden">
        {text ??
          (characters > 0
            ? translate('fork.loops.handoff.copies.total', '{{characters}} characters', {
                characters: uiNumberFormat({}).format(characters)
              })
            : null)}
      </p>
      {listing?.status === 'failed' ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            // the button goes away once this works
            listRef.current?.focus()
            retry()
          }}
        >
          {translate('fork.loops.handoff.copies.retry', 'Try again')}
        </Button>
      ) : null}
    </div>
  )
}

/** Chooses which saved exact copies each new session of a loop is given. */
export function LoopExactCopies({
  workspace,
  isTooMany,
  ...choice
}: ExactCopiesProps & {
  /** Null when another computer has the project, whose copies aren't named here. */
  workspace: string | null
  isTooMany: boolean
}): React.JSX.Element {
  const labelId = `${choice.idPrefix}-exact-copies`
  return (
    <div role="group" aria-labelledby={labelId} className="space-y-2">
      <p id={labelId} className="text-sm leading-none font-medium">
        {translate('fork.loops.handoff.copies.label', 'Exact copies to give each new session')}
      </p>
      {workspace === null ? (
        <p className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.handoff.copies.otherComputer',
            'Choose exact copies in Quirky on the computer that has this project.'
          )}
        </p>
      ) : (
        <ExactCopyChecklist key={workspace} workspace={workspace} {...choice} />
      )}
      {isTooMany ? (
        <p role="alert" className="text-[11px] text-destructive">
          {translate('fork.loops.handoff.copies.tooMany', 'Choose up to 20 exact copies.')}
        </p>
      ) : null}
    </div>
  )
}
