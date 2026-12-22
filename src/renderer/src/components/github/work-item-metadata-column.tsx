import React, { useState } from 'react'
import { LoaderCircle, Pencil } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

function CheckIcon(): React.JSX.Element {
  return (
    <svg className="size-2.5" viewBox="0 0 12 12" fill="none">
      <path
        d="M2 6l3 3 5-5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export type MetadataOption = {
  value: string
  detail?: string | null
  avatarUrl?: string
}

/** A labelled value list with a multi-select editor, for a work item's assignees or labels. */
export function WorkItemMetadataColumn({
  title,
  editLabel,
  disabled = false,
  pending,
  options,
  isSelected,
  emptyLabel,
  isEmpty,
  footer,
  onToggle,
  children
}: {
  title: string
  editLabel: string
  disabled?: boolean
  pending: boolean
  options: { data: MetadataOption[]; loading: boolean; error: string | null }
  isSelected: (value: string) => boolean
  emptyLabel: string
  isEmpty: boolean
  /** Extra row under the options; call `close` before leaving the app. */
  footer?: (close: () => void) => React.ReactNode
  onToggle: (value: string) => void
  children: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <section className="min-w-0">
      <div className="mb-2 flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
        <span>{title}</span>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={disabled || pending || options.loading}
              aria-label={editLabel}
              className="rounded p-0.5 text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              {pending ? (
                <LoaderCircle className="size-3 animate-spin" />
              ) : (
                <Pencil className="size-3" />
              )}
            </button>
          </PopoverTrigger>
          <PopoverContent className="popover-scroll-content scrollbar-sleek w-60 p-1" align="end">
            {options.error ? (
              <div className="px-2 py-3 text-center text-[12px] text-destructive">
                {options.error}
              </div>
            ) : (
              options.data.map((option) => {
                const selected = isSelected(option.value)
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => onToggle(option.value)}
                    className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-[12px] hover:bg-accent"
                  >
                    <span
                      className={cn(
                        'flex size-3.5 items-center justify-center rounded-sm border',
                        selected
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-input'
                      )}
                    >
                      {selected && <CheckIcon />}
                    </span>
                    {option.avatarUrl ? (
                      <img src={option.avatarUrl} alt="" className="size-5 rounded-full" />
                    ) : null}
                    <span className="min-w-0 flex-1 text-left">
                      <span className="block truncate">{option.value}</span>
                      {option.detail ? (
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {option.detail}
                        </span>
                      ) : null}
                    </span>
                  </button>
                )
              })
            )}
            {footer?.(() => setOpen(false))}
          </PopoverContent>
        </Popover>
      </div>
      {isEmpty ? <div className="text-[12px] text-muted-foreground">{emptyLabel}</div> : children}
    </section>
  )
}

type AssigneeOption = { login: string; name: string | null; avatarUrl: string }

export function toAssigneeOptions<T extends { data: AssigneeOption[] }>(
  assignees: T
): Omit<T, 'data'> & { data: MetadataOption[] } {
  return {
    ...assignees,
    data: assignees.data.map(({ login, name, avatarUrl }) => ({
      value: login,
      detail: name,
      avatarUrl
    }))
  }
}
