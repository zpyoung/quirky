import { translate } from '@/i18n/i18n'
import { ChatViewComposer } from '../chat-view-kit/ChatViewComposer'
import { ChatViewHeader } from '../chat-view-kit/ChatViewHeader'

/** Stands in while a view's module loads: the chat's own header and composer stay usable. */
export function PluginChatViewOpening({ name }: { name: string }): React.JSX.Element {
  return (
    <>
      <ChatViewHeader />
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
        <p role="status" className="text-xs text-muted-foreground">
          {translate('components.chatPlugin.pluginView.opening', 'Opening {{name}}’s chat view…', {
            name
          })}
        </p>
        <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
        <div className="h-3 w-1/2 animate-pulse rounded bg-muted" />
        <div className="h-3 w-3/5 animate-pulse rounded bg-muted" />
      </div>
      <ChatViewComposer />
    </>
  )
}
