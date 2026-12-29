import { useEffect, useRef } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Bug,
  Check,
  ChevronsUp,
  ChevronDown,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleSlash,
  Equal,
  FlaskConical,
  Inbox,
  Lightbulb,
  Minus,
  Plus,
  Search,
  SquareCheck,
  X,
  type LucideIcon
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ShortcutKeyCombo } from '@/components/ShortcutKeyCombo'
import { cn } from '@/lib/utils'
import type { IssueKind, IssueLabel, IssuePriority } from '../../../plugins/issues/src/issue-types'
import type { DesignProps, IssueRecord, IssueStatus } from './model'

const statuses = {
  triage: { name: 'Triage', icon: Inbox, color: 'text-status-warning' },
  backlog: { name: 'Backlog', icon: CircleDashed, color: 'text-muted-foreground' },
  todo: { name: 'To do', icon: Circle, color: 'text-muted-foreground' },
  in_progress: { name: 'In progress', icon: CircleDot, color: 'text-status-info' },
  done: { name: 'Done', icon: CircleCheck, color: 'text-status-success' },
  canceled: { name: 'Canceled', icon: CircleSlash, color: 'text-muted-foreground' }
}
export const statusLabel = (status: IssueStatus) => statuses[status].name
export const kindLabel = { bug: 'Bug', task: 'Task', test_gap: 'Test gap', idea: 'Idea' }
const kinds = { bug: Bug, task: SquareCheck, test_gap: FlaskConical, idea: Lightbulb }
const priorities = { urgent: ChevronsUp, high: ArrowUp, medium: Equal, low: ArrowDown, none: Minus }

export function StatusIcon({ status, className }: { status: IssueStatus; className?: string }) {
  const { icon: Icon, color, name } = statuses[status]
  return <Icon role="img" aria-label={name} className={cn('size-3.5 shrink-0', color, className)} />
}

function SymbolHint({
  icon: Icon,
  label,
  color
}: {
  icon: LucideIcon
  label: string
  color?: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={label}
          className={cn('inline-flex shrink-0 text-muted-foreground', color)}
        >
          <Icon className="size-3.5" aria-hidden />
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export function KindIcon({ kind }: { kind: IssueKind }) {
  return <SymbolHint icon={kinds[kind]} label={kindLabel[kind]} />
}

export function PriorityIcon({ priority }: { priority: IssuePriority }) {
  return (
    <SymbolHint
      icon={priorities[priority]}
      label={priority === 'none' ? 'No priority' : `${priority} priority`}
      color={priority === 'urgent' ? 'text-status-warning' : undefined}
    />
  )
}

export function LabelChip({ label }: { label: IssueLabel }) {
  return (
    <span className="max-w-full truncate rounded-full border border-border bg-muted/50 px-2 py-0.5 text-2xs text-muted-foreground">
      {label.name}
    </span>
  )
}

export function NewIssueButton({ onClick }: { onClick: () => void }) {
  return (
    <Button id="new-issue" size="sm" onClick={onClick}>
      <Plus aria-hidden />
      New issue
    </Button>
  )
}

export function MoveMenu({ issue, move }: Pick<DesignProps, 'move'> & { issue: IssueRecord }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          aria-label={`Move ${issue.id} from ${statusLabel(issue.status)}`}
        >
          <StatusIcon status={issue.status} />
          {statusLabel(issue.status)}
          <ChevronDown className="text-muted-foreground" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {(['backlog', 'todo', 'in_progress', 'done'] as const).map((status) => (
          <DropdownMenuItem
            key={status}
            onSelect={() => move(issue, status)}
            disabled={status === issue.status}
          >
            <StatusIcon status={status} />
            {statusLabel(status)}
            {status === issue.status && <Check className="ml-auto" aria-hidden />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function matchesQuery(issue: IssueRecord, query: string) {
  const needle = query.trim().toLowerCase()
  return (
    !needle ||
    [issue.id, issue.title, issue.description, ...issue.labels.map((label) => label.name)].some(
      (field) => field.toLowerCase().includes(needle)
    )
  )
}

export function SearchBox({
  value,
  onChange,
  className
}: {
  value: string
  onChange: (value: string) => void
  className?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (
        event.key !== '/' ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.isComposing ||
        event.defaultPrevented ||
        !input.current?.getClientRects().length
      ) {
        return
      }
      if (
        event.target instanceof Element &&
        event.target.closest('input, textarea, [contenteditable], [role="dialog"], [role="menu"]')
      ) {
        return
      }
      event.preventDefault()
      input.current.focus()
    }
    document.addEventListener('keydown', focusSearch)
    return () => document.removeEventListener('keydown', focusSearch)
  }, [])
  return (
    <div className={cn('relative min-w-0', className)}>
      <Search
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <Input
        ref={input}
        id="issue-search"
        aria-label="Search issues"
        placeholder="Search issues"
        aria-keyshortcuts="/"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-8 px-8 text-sm"
      />
      {value ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              aria-label="Clear search"
              size="icon-xs"
              variant="ghost"
              className="absolute top-1 right-1"
              onClick={() => {
                onChange('')
                input.current?.focus()
              }}
            >
              <X />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Clear search</TooltipContent>
        </Tooltip>
      ) : (
        <ShortcutKeyCombo
          keys={['/']}
          className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2"
          keyCapClassName="min-w-4 px-1 py-0 text-2xs"
        />
      )}
    </div>
  )
}
