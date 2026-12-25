import { useState } from 'react'
import { BookmarkPlus } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import {
  captureWorkspaceId,
  offerCapture,
  useWorkspaceCaptureReviewers
} from '@/lib/plugin-capture-offer'

/** Offers the selected text and nothing else. The rest of the terminal is never read. */
export function TerminalCaptureMenuItems({
  worktreeId,
  readSelection
}: {
  worktreeId: string
  readSelection: () => string
}): React.JSX.Element | null {
  const reviewers = useWorkspaceCaptureReviewers(worktreeId)
  const [text] = useState(readSelection)
  if (!text.trim()) {
    return null
  }
  return (
    <>
      {reviewers.map((reviewer) => (
        <DropdownMenuItem
          key={reviewer.pluginKey}
          onSelect={() =>
            offerCapture(reviewer, {
              title: translate('plugins.capture.terminalTitle', 'Terminal output'),
              workspaceId: captureWorkspaceId(worktreeId),
              source: { kind: 'terminal' },
              text
            })
          }
        >
          <BookmarkPlus />
          {reviewer.title}
        </DropdownMenuItem>
      ))}
    </>
  )
}
