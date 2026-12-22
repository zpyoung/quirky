import type { ReactNode, RefObject } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import './chat-view.css'

/** A chat's scrolling column: the older-messages button, a failed read, then what it is given. */
export function ChatTranscript({
  scroller,
  column,
  onScroll,
  findBar,
  hasOlder,
  loadingOlder,
  onLoadOlder,
  failed,
  children
}: {
  scroller: RefObject<HTMLDivElement | null>
  column: RefObject<HTMLDivElement | null>
  onScroll: () => void
  findBar?: ReactNode
  hasOlder: boolean
  loadingOlder: boolean
  onLoadOlder: () => void
  failed: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <div className="relative min-h-0 flex-1">
      {findBar && <div className="absolute top-2 right-3 z-10">{findBar}</div>}
      <div
        ref={scroller}
        data-native-chat-scroll=""
        onScroll={onScroll}
        className="chat-view-list h-full overflow-y-auto scrollbar-sleek"
      >
        <div
          ref={column}
          data-native-chat-transcript-column=""
          data-chat-media-transcript=""
          className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-4 px-3 py-4 sm:px-4"
        >
          {hasOlder && (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={loadingOlder}
                onClick={onLoadOlder}
              >
                {loadingOlder
                  ? translate('components.chat.view.loadingOlderMessages', 'Loading older messages')
                  : translate('components.chat.view.loadOlderMessages', 'Load older messages')}
              </Button>
            </div>
          )}
          {failed && (
            <p role="alert" className="text-sm text-destructive">
              {translate('components.chat.view.couldNotLoadChat', 'Could not load this chat.')}
            </p>
          )}
          {children}
        </div>
      </div>
    </div>
  )
}
