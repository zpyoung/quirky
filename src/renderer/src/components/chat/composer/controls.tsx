import { translate } from '@/i18n/i18n'
import { ArrowUp, Loader2, MessagesSquare, Mic, Paperclip, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { keepFocusPressProps } from '@/lib/focus-keeping-press'

export function AttachButton({
  disabled,
  reason,
  onAttach
}: {
  disabled: boolean
  reason?: string
  onAttach: () => void
}): React.JSX.Element {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={translate('components.chat.composer.attachFiles', 'Attach files')}
      title={
        reason ??
        translate('components.chat.composer.attachFilesOrImages', 'Attach files or images')
      }
      disabled={disabled}
      onClick={onAttach}
    >
      <Paperclip />
    </Button>
  )
}

// both disable or unmount after a press, which would drop focus to the body
export function StopButton({ onStop }: { onStop: () => void }): React.JSX.Element {
  return (
    <Button
      type="button"
      variant="destructive"
      size="icon-xs"
      aria-label={translate('components.chat.composer.stop', 'Stop')}
      title={translate('components.chat.composer.stopEsc', 'Stop (Esc)')}
      onClick={onStop}
      {...keepFocusPressProps}
    >
      <Square />
    </Button>
  )
}

export function SendButton({
  disabled,
  pending = false,
  title,
  onSend
}: {
  disabled: boolean
  pending?: boolean
  title: string
  onSend: () => void
}): React.JSX.Element {
  return (
    <Button
      type="button"
      size="icon-xs"
      aria-label={translate('components.chat.composer.send', 'Send')}
      title={title}
      disabled={disabled}
      aria-busy={pending || undefined}
      onClick={onSend}
      {...keepFocusPressProps}
    >
      {pending ? <Loader2 className="animate-spin" /> : <ArrowUp />}
    </Button>
  )
}

export function DictationButton({
  disabled,
  isDictating,
  isHoldMode,
  onToggle,
  onHoldStart,
  onHoldEnd
}: {
  disabled: boolean
  isDictating: boolean
  isHoldMode: boolean
  onToggle: () => void
  onHoldStart: () => void
  onHoldEnd: () => void
}): React.JSX.Element {
  const label = isDictating
    ? translate('components.native-chat.composer.stopDictation', 'Stop dictation')
    : translate('components.native-chat.composer.startDictation', 'Start dictation')
  const holds = isHoldMode && !disabled
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={isDictating ? 'secondary' : 'ghost'}
          size="icon-xs"
          aria-label={label}
          disabled={disabled}
          {...keepFocusPressProps}
          onClick={isHoldMode ? undefined : onToggle}
          onPointerDown={(event) => {
            if (!holds) {
              return
            }
            event.preventDefault()
            onHoldStart()
          }}
          onPointerUp={() => {
            if (holds) {
              onHoldEnd()
            }
          }}
          onPointerCancel={() => {
            if (holds) {
              onHoldEnd()
            }
          }}
          onPointerLeave={(event) => {
            if (holds && event.buttons === 1) {
              onHoldEnd()
            }
          }}
        >
          {isDictating ? <Square className="fill-current" /> : <Mic />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function DebateButton({
  disabled,
  onOpen
}: {
  disabled: boolean
  onOpen: () => void
}): React.JSX.Element {
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="shrink-0"
      title={translate('components.chat.composer.debateButtonHint', 'Debate a peer on a topic')}
      disabled={disabled}
      onClick={onOpen}
    >
      <MessagesSquare />
      <span className="hidden @md/toolbar:inline">
        {translate('components.chat.composer.debate', 'Debate')}
      </span>
    </Button>
  )
}
