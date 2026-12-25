import { useReducer, useState } from 'react'
import { Pin } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger
} from '@/components/ui/sheet'
import { translate } from '@/i18n/i18n'
import { useStructuredAgentSessionLaunchDraft } from '@/lib/structured-agent-session-launch-registry'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import { useHostStructuredAgent } from '@/runtime/use-host-structured-agent'
import { AGENT_SESSION_CONTEXT_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-runtime-capabilities'
import { ChatContextCost } from './ChatContextCost'
import { ChatContextEntries } from './ChatContextEntries'
import { ChatContextGoalForm, ChatContextPinForm } from './ChatContextForms'
import { ChatContextRequests } from './ChatContextRequests'
import { ProjectKnowledge } from './ProjectKnowledge'
import { problemWords, standingWords } from './chat-context-words'
import { useChatContext } from './use-chat-context'
import type { InspectedChat } from './use-chat-inspection'

type Chat = Pick<InspectedChat, 'target' | 'sessionId' | 'turn'>

function ChatContextInspector(chat: InspectedChat): React.JSX.Element {
  const { context, failed, changing, problem, reload, change } = useChatContext(chat)
  const retry = (
    <div role="alert" className="flex items-center justify-between gap-2 text-xs">
      <span className="text-destructive">{problemWords('not-reached')}</span>
      <Button type="button" variant="outline" size="xs" onClick={reload}>
        {translate('components.chat.context.retry', 'Retry')}
      </Button>
    </div>
  )
  if (!context) {
    return failed ? (
      retry
    ) : (
      <p role="status" className="text-xs text-muted-foreground">
        {translate('components.chat.context.loading', 'Loading pinned context…')}
      </p>
    )
  }
  const standing = standingWords(context.standing)
  if (context.standing.state === 'unsupported') {
    return <p className="text-xs text-muted-foreground">{standing}</p>
  }
  return (
    <>
      {failed ? retry : null}
      {standing ? (
        <p
          role="status"
          data-chat-context-standing={context.standing.state}
          className={
            context.standing.state === 'off'
              ? 'rounded-md bg-status-warning-background p-2 text-xs text-status-warning-foreground'
              : 'text-xs text-muted-foreground'
          }
        >
          {standing}
        </p>
      ) : null}
      <ChatContextGoalForm
        key={context.goal?.id ?? 'none'}
        goal={context.goal}
        changing={changing}
        change={change}
      />
      <ChatContextPinForm hasGoal={context.goal !== null} changing={changing} change={change} />
      {problem ? (
        <p role="alert" className="text-xs text-destructive">
          {problemWords(problem)}
        </p>
      ) : null}
      <ChatContextRequests context={context} />
      <ChatContextEntries context={context} changing={changing} change={change} />
    </>
  )
}

/** Opens the chat's pinned context. Only Pi's own protocol takes any, so other chats have no
 *  button, and a draft has none until its first message creates the chat. */
export function ChatContextAction({
  agent,
  ...chat
}: Chat & { agent: string }): React.JSX.Element | null {
  const driver = useHostStructuredAgent(chat.target, agent)?.driver
  const support = useStructuredAgentSessionHostCapabilityState(
    chat.target,
    AGENT_SESSION_CONTEXT_RUNTIME_CAPABILITY
  )
  const draft = useStructuredAgentSessionLaunchDraft(chat.sessionId)
  const [open, setOpen] = useState(false)
  // Pins and project knowledge share the room of a request, so a change to one can move the other.
  const [changes, changed] = useReducer((count: number) => count + 1, 0)
  if (driver !== 'pi-rpc' || draft) {
    return null
  }
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          title={translate('components.chat.context.open', 'Pin context and see what was sent')}
        >
          <Pin aria-hidden="true" />
          <span className="sr-only @2xl/header:not-sr-only">
            {translate('components.chat.context.button', 'Context')}
          </span>
        </Button>
      </SheetTrigger>
      <SheetContent side="right" className="sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{translate('components.chat.context.title', 'Pinned context')}</SheetTitle>
          <SheetDescription>
            {translate(
              'components.chat.context.description',
              'What you pin is added to each request this chat sends, until you unpin it.'
            )}
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-4 scrollbar-sleek">
          {support === 'supported' ? (
            <>
              <ChatContextInspector {...chat} changes={changes} changed={changed} />
              <ProjectKnowledge {...chat} changes={changes} changed={changed} />
              <ChatContextCost {...chat} />
            </>
          ) : (
            <p role="status" className="text-xs text-muted-foreground">
              {support === 'unsupported'
                ? translate(
                    'components.chat.context.olderHost',
                    'Update Quirky on this chat’s computer to pin context.'
                  )
                : translate(
                    'components.chat.context.hostUnknown',
                    'Waiting for this chat’s computer to answer…'
                  )}
            </p>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
