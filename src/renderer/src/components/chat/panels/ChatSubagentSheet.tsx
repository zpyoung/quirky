import { useLayoutEffect, useRef } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { translate } from '@/i18n/i18n'
import { isImeOwnedKeyboardEvent } from '@/lib/ime-composition-keyboard-event'
import {
  nativeChatSubagentPreview,
  type NativeChatSubagentDetails
} from '../../../../../shared/native-chat-subagent-details'
import { describeLatestToolCall } from '../../../../../shared/native-chat-tool-activity'
import {
  isTextBlock,
  isToolCallBlock,
  type NativeChatSubagentEntry
} from '../../../../../shared/native-chat-types'
import { SubagentFacts, SubagentRow } from '../cards/SubagentRow'
import { ChatMarkdown, type ChatMarkdownProps } from '../markdown'

export function ChatSubagentSheet({
  container,
  entry,
  entries,
  details,
  onSelect,
  onClose,
  onRestoreFocus,
  hasOlder,
  loadingOlder,
  onLoadOlder,
  markdown,
  waiting
}: {
  container: HTMLElement
  entry: NativeChatSubagentEntry | undefined
  entries: readonly NativeChatSubagentEntry[]
  details: NativeChatSubagentDetails | undefined
  onSelect: (id: string) => void
  onClose: () => void
  onRestoreFocus: () => void
  hasOlder: boolean
  loadingOlder: boolean
  markdown: Pick<ChatMarkdownProps, 'assets' | 'onOpenLink'>
  waiting: boolean
  onLoadOlder: () => void
}) {
  const back = useRef<HTMLButtonElement>(null)
  const activeId = entry?.id
  useLayoutEffect(() => {
    if (activeId && document.activeElement === document.body) {
      back.current?.focus({ preventScroll: true })
    }
  }, [activeId])
  const messages = details?.messages ?? []
  const parentId = details?.parentId
  const parent = entries.find(
    (candidate) => candidate.id !== entry?.id && candidate.id === parentId
  )
  const { model, role, tool, reply } = entry ? nativeChatSubagentPreview(entry, details) : {}
  const children = entry
    ? entries.filter(
        (candidate) =>
          candidate.id !== entry.id &&
          candidate.id !== parentId &&
          details?.children?.has(candidate.id)
      )
    : []
  const hasReply = messages.some(
    (message) =>
      message.role === 'assistant' &&
      message.blocks.some((block) => isTextBlock(block) && block.text.trim())
  )
  const main = translate('components.chat.subagents.mainAgent', 'Main agent')
  const backOrClose = () => {
    if (parent) {
      onSelect(parent.id)
    } else {
      onClose()
    }
  }
  return (
    <Sheet
      modal={false}
      open={entry !== undefined}
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      {entry && (
        <div className="absolute inset-0 z-40 bg-foreground/20" aria-hidden onClick={onClose} />
      )}
      <SheetContent
        portalContainer={container}
        side="bottom"
        data-chat-subagent-sheet=""
        aria-describedby={undefined}
        onKeyDown={(event) => {
          if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) {
            return
          }
          if (event.key === 'Escape' && !isImeOwnedKeyboardEvent(event.nativeEvent)) {
            event.preventDefault()
            event.stopPropagation()
            backOrClose()
          } else if (/^[1-9]$/.test(event.key)) {
            event.stopPropagation()
          }
        }}
        className="absolute max-h-[85%] min-h-[40%] rounded-t-xl border-border bg-card text-card-foreground shadow-floating backdrop-blur-none motion-reduce:animate-none dark:bg-card dark:shadow-floating"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          back.current?.focus({ preventScroll: true })
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onRestoreFocus()
        }}
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => event.preventDefault()}
      >
        {entry && (
          <>
            <SheetHeader className="gap-2 border-b border-border pr-12">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  ref={back}
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="max-w-full"
                  onClick={backOrClose}
                >
                  <ArrowLeft aria-hidden />
                  <span className="truncate">
                    {parent
                      ? translate('components.chat.subagents.backTo', 'Back to {{name}}', {
                          name: parent.label
                        })
                      : main}
                  </span>
                </Button>
                {entries.length > 1 && (
                  <Select value={entry.id} onValueChange={onSelect}>
                    <SelectTrigger
                      size="sm"
                      className="max-w-full min-w-0 text-sm"
                      aria-label={translate('components.native-chat.subagents.unnamed', 'Subagent')}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      {entries.map((candidate) => (
                        <SelectItem key={candidate.id} value={candidate.id}>
                          {candidate.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
              <SheetTitle
                className={entries.length > 1 ? 'sr-only' : 'text-sm [overflow-wrap:anywhere]'}
              >
                {entry.label}
              </SheetTitle>
              <p className="text-xs text-muted-foreground">
                <SubagentFacts entry={entry} />
                {role && ` · ${role}`}
                {model && ` · ${model}`}
              </p>
            </SheetHeader>
            <div
              key={entry.id}
              className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto overscroll-contain px-4 py-3 scrollbar-sleek"
              tabIndex={0}
            >
              {waiting && (
                <p className="text-xs text-chat-warning">
                  {translate(
                    'components.chat.subagents.waitingInConversation',
                    'Return to the conversation to answer a pending request.'
                  )}
                </p>
              )}
              {hasOlder && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={loadingOlder}
                  onClick={onLoadOlder}
                  className="self-start"
                >
                  {loadingOlder
                    ? translate(
                        'components.chat.view.loadingOlderMessages',
                        'Loading older messages'
                      )
                    : translate('components.chat.view.loadOlderMessages', 'Load older messages')}
                </Button>
              )}
              {messages.map((message) => {
                const text =
                  message.role === 'user' || message.role === 'assistant'
                    ? message.blocks
                        .filter(isTextBlock)
                        .map((block) => block.text)
                        .join('\n\n')
                        .trim()
                    : ''
                const calls = message.blocks.filter(isToolCallBlock)
                if (!text && calls.length === 0) {
                  return null
                }
                return (
                  <div key={message.id} className="space-y-1">
                    {text && (
                      <>
                        {message.role === 'user' && (
                          <p className="text-xs font-medium text-muted-foreground">
                            {translate('components.chat.subagents.prompt', 'Prompt')}
                          </p>
                        )}
                        <ChatMarkdown text={text} {...markdown} />
                      </>
                    )}
                    {calls.map((call, index) => (
                      <p
                        key={index}
                        className="text-xs text-muted-foreground [overflow-wrap:anywhere]"
                      >
                        {describeLatestToolCall(call)}
                      </p>
                    ))}
                  </div>
                )
              })}
              {!hasReply && reply && <p className="text-sm [overflow-wrap:anywhere]">{reply}</p>}
              {tool && (
                <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{tool}</p>
              )}
              {children.length > 0 && (
                <ul>
                  {children.map((child) => (
                    <SubagentRow key={child.id} entry={child} />
                  ))}
                </ul>
              )}
              {messages.length === 0 && !reply && !tool && (
                <p className="text-sm text-muted-foreground">
                  {translate(
                    'components.chat.subagents.noTranscript',
                    'No subagent transcript in the loaded history.'
                  )}
                </p>
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
