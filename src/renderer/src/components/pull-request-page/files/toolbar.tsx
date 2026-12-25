import React from 'react'
import { MoreHorizontal, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store'
import { isPRFileViewed } from '@/components/github/pr-file-content-size'
import { translate } from '@/i18n/i18n'
import type { GitHubPRFile } from '../../../../../shared/github/pull-request-types'

export function PRFilesDiffToolbar({
  files,
  behaviorToggle,
  fileTreeCollapsed,
  allSectionsCollapsed,
  sideBySide,
  onToggleFileTree,
  onToggleAllCollapsed,
  onToggleSideBySide
}: {
  files: GitHubPRFile[]
  behaviorToggle: React.ReactNode
  fileTreeCollapsed: boolean
  allSectionsCollapsed: boolean
  sideBySide: boolean
  onToggleFileTree: () => void
  onToggleAllCollapsed: () => void
  onToggleSideBySide: () => void
}): React.JSX.Element {
  const diffWordWrap = useAppStore((state) => state.settings?.diffWordWrap === true)
  const diffShowWhitespace = useAppStore((state) => state.settings?.diffShowWhitespace === true)
  const updateSettings = useAppStore((state) => state.updateSettings)
  const viewedCount = files.reduce((count, file) => count + Number(isPRFileViewed(file)), 0)
  const treeLabel = fileTreeCollapsed
    ? translate('auto.components.PullRequestPage.319cf2d54b', 'Show file tree')
    : translate('auto.components.editor.CombinedDiffFileTree.21783df79f', 'Collapse file tree')
  const TreeIcon = fileTreeCollapsed ? PanelLeftOpen : PanelLeftClose
  const inlineLabel = translate('auto.components.PullRequestPage.e5f4a24f78', 'Inline')
  const splitLabel = translate('auto.components.PullRequestPage.1378d79e83', 'Side by Side')
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border bg-background px-3 py-1.5 text-xs text-muted-foreground">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={treeLabel}
            onClick={onToggleFileTree}
          >
            <TreeIcon className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{treeLabel}</TooltipContent>
      </Tooltip>
      <span className="h-1 w-12 shrink-0 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <span
          className="block h-full rounded-full bg-primary"
          style={{ width: `${files.length ? (viewedCount / files.length) * 100 : 0}%` }}
        />
      </span>
      <span className="min-w-0 flex-1 truncate tabular-nums">
        {viewedCount} / {files.length}{' '}
        {translate('auto.components.PullRequestPage.89e80af1c7', 'files viewed')}
      </span>
      {behaviorToggle}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label={translate('reviewLayout.diffOptions', 'Diff options')}
          >
            {sideBySide ? splitLabel : inlineLabel}
            <MoreHorizontal className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup
            value={sideBySide ? 'split' : 'inline'}
            onValueChange={(value) => {
              if ((value === 'split') !== sideBySide) {
                onToggleSideBySide()
              }
            }}
          >
            <DropdownMenuRadioItem value="inline">{inlineLabel}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="split">{splitLabel}</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem
            checked={diffWordWrap}
            onCheckedChange={(checked) => void updateSettings({ diffWordWrap: checked })}
          >
            {translate('reviewLayout.wrapLines', 'Wrap lines')}
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={diffShowWhitespace}
            onCheckedChange={(checked) => void updateSettings({ diffShowWhitespace: checked })}
          >
            {translate('reviewLayout.showWhitespaceChanges', 'Show whitespace changes')}
          </DropdownMenuCheckboxItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onToggleAllCollapsed}>
            {allSectionsCollapsed
              ? translate('auto.components.PullRequestPage.eb722a5a8c', 'Expand All')
              : translate('auto.components.PullRequestPage.dd94111c18', 'Collapse All')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
