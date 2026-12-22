import type React from 'react'
import { ArrowRight, ChevronDown, ExternalLink, FolderOpen, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'

/**
 * The primary action of a work item: open its attached workspace, or start one. The menu holds the
 * secondary choices and is omitted when there are none.
 */
export function WorkspaceStartButton({
  attached,
  labels,
  external,
  openIcon = 'arrow',
  onOpenOrStart,
  onStartNew
}: {
  attached: boolean
  labels: {
    open: string
    openAria: string
    start: string
    startAria: string
    startNew: string
    more: string
  }
  /** Provider link repeated in the menu; `always` keeps the menu when nothing is attached. */
  external?: { label: string; url: string; always?: boolean }
  openIcon?: 'arrow' | 'folder'
  onOpenOrStart: () => void
  onStartNew: () => void
}): React.JSX.Element {
  const showFolder = attached && openIcon === 'folder'
  const primary = (
    <Button
      type="button"
      size="sm"
      onClick={onOpenOrStart}
      className="gap-1.5 whitespace-nowrap"
      aria-label={attached ? labels.openAria : labels.startAria}
    >
      {showFolder ? <FolderOpen className="size-3.5" /> : null}
      {attached ? labels.open : labels.start}
      {showFolder ? null : <ArrowRight className="size-3.5" />}
    </Button>
  )
  if (!attached && !external?.always) {
    return primary
  }
  return (
    <DropdownMenu modal={false}>
      <ButtonGroup>
        {primary}
        <DropdownMenuTrigger asChild>
          <Button type="button" size="icon-sm" aria-label={labels.more}>
            <ChevronDown className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
      </ButtonGroup>
      <DropdownMenuContent align="end">
        {attached ? (
          <DropdownMenuItem onSelect={onStartNew}>
            <Plus className="size-4" />
            {labels.startNew}
          </DropdownMenuItem>
        ) : null}
        {external ? (
          <DropdownMenuItem onSelect={() => window.api.shell.openUrl(external.url)}>
            <ExternalLink className="size-4" />
            {external.label}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
