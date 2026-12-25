import type React from 'react'
import { BookmarkPlus } from 'lucide-react'
import { HeaderIconButton } from '@/components/header-icon-button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { offerCapture } from '@/lib/plugin-capture-offer'
import type { ChatView } from '../../../../../shared/plugins/chat-workflow'
import type { ChatCapture } from '../turn/use-chat-capture'

/** Saves one decision of the side panel. It sits in the header because a plugin may draw the cards. */
export function WorkflowRailCaptures({
  instanceId,
  rail,
  capture
}: {
  instanceId: string
  rail: ChatView['blocks']
  capture: ChatCapture
}): React.JSX.Element | null {
  const decisions = rail.flatMap(({ id, title, body }) =>
    title && body ? [{ id, title, body }] : []
  )
  if (decisions.length === 0) {
    return null
  }
  return (
    <>
      {capture.reviewers.map((reviewer) => (
        <DropdownMenu key={reviewer.pluginKey}>
          <DropdownMenuTrigger asChild>
            <HeaderIconButton label={reviewer.title}>
              <BookmarkPlus aria-hidden="true" />
            </HeaderIconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-w-80">
            {decisions.map(({ id, title, body }) => (
              <DropdownMenuItem
                key={id}
                onSelect={() =>
                  offerCapture(
                    reviewer,
                    capture.offerOf(
                      { kind: 'card', id: `${instanceId}:${id}` },
                      `${title}\n${body}`,
                      title
                    )
                  )
                }
              >
                <span className="truncate">{title}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ))}
    </>
  )
}
