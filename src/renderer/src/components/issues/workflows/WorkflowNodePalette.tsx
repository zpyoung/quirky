import React, { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  WORKFLOW_PALETTE,
  isStartWorkKind,
  workflowKindLabel,
  workflowPaletteGroupLabel,
  type WorkflowPaletteGroup,
  type WorkflowPaletteKind
} from './workflow-editor-model'

const GROUP_ORDER: readonly WorkflowPaletteGroup[] = [
  'conditions',
  'startWork',
  'waits',
  'issueActions',
  'notify'
]

type WorkflowNodePaletteProps = {
  /** False for an Also runs workflow, which cannot start work. */
  claimsIssue: boolean
  onPick: (kind: WorkflowPaletteKind) => void
  /** The element that opens the palette. */
  children: React.ReactElement
}

/** Node types a workflow can add, grouped; start-work types are disabled for an Also runs workflow. */
export function WorkflowNodePalette({
  claimsIssue,
  onPick,
  children
}: WorkflowNodePaletteProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="start" className="w-60">
        <Command surface="inline" density="menu">
          <CommandList>
            {GROUP_ORDER.map((group) => {
              const items = WORKFLOW_PALETTE.filter((item) => item.group === group)
              const blocked = group === 'startWork' && !claimsIssue
              return (
                <CommandGroup key={group} heading={workflowPaletteGroupLabel(group)}>
                  {blocked ? (
                    <p className="px-2 pb-1 text-2xs text-muted-foreground">
                      {translate(
                        'issues.workflows.palette.alsoRunsBlocked',
                        "Also runs workflows can't start work"
                      )}
                    </p>
                  ) : null}
                  {items.map((item) => (
                    <CommandItem
                      key={item.kind}
                      value={item.kind}
                      disabled={blocked && isStartWorkKind(item.kind)}
                      onSelect={() => {
                        setOpen(false)
                        onPick(item.kind)
                      }}
                    >
                      {workflowKindLabel(item.kind)}
                    </CommandItem>
                  ))}
                </CommandGroup>
              )
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
