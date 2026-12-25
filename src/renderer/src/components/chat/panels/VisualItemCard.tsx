import { useMemo, type ReactNode } from 'react'
import { ResourceViewPanel } from '@/components/resource-view/ResourceViewPanel'
import { translate } from '@/i18n/i18n'
import { structuredAgentSessionHostKey } from '@/runtime/structured-agent-session-host-capability'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { PanelLinkOpener } from './panel-link-opening'
import {
  readStoredViewInteraction,
  viewInteractionState
} from '../../../../../shared/view-spec/view-interaction-record'
import { useVisualSpec } from './use-visual-spec'
import type { ViewReplySurface } from '../../../../../shared/view-spec/view-answer-phase'
import { viewReplyKey } from '../../../../../shared/view-spec/view-reply-progress'
import { ViewCard } from './view-render/ViewCard'
import type { WorkspaceImage } from './view-render/view-runtime'
import { ViewSpecError } from './view-render/ViewSpecError'
import type {
  VisualRenderItem,
  VisualSpecState
} from '../../../../../shared/view-spec/visual-item-spec'
import { visualItemTitle } from '../../../../../shared/view-spec/visual-item-title'
import './panels.css'

export type VisualItemCardProps = {
  item: VisualRenderItem
  sessionId: string
  target: RuntimeClientTarget
  workspaceRoot: string | null
  framed?: boolean
  worktreeId?: string | null
  onOpenLink?: PanelLinkOpener
  readWorkspaceImage?: (relativePath: string) => Promise<WorkspaceImage>
  /** How the chat answers its views; absent where the card is only shown. */
  viewReplies?: ViewReplySurface
}

function failureWords(state: Extract<VisualSpecState, { kind: 'failed' }>): string {
  switch (state.reason) {
    case 'missing':
      return translate(
        'components.chat.panels.visualHostMissing',
        'The host no longer has this visual.'
      )
    case 'too-large':
      return translate('components.chat.panels.visualTooLarge', 'This visual is too large to show.')
    case 'unreadable':
      return state.message
  }
}

/** The question of a decision whose card cannot be drawn, so it can still be answered in words. */
function DecisionInWords({ item, children }: { item: VisualRenderItem; children: ReactNode }) {
  const interaction = readStoredViewInteraction(item.body.interaction)
  if (!interaction || interaction.reply || item.body.closed) {
    return children
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {children}
      <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{interaction.text}</p>
      <p className="text-xs text-muted-foreground">
        {translate(
          'components.chat.viewReply.incomplete',
          "This card isn't all here, so it can't take an answer. Reply in a message."
        )}
      </p>
    </div>
  )
}

/** One `visual` journal item as a card. A proposed resource view is read from its host instead of the chat. */
export function VisualItemCard(props: VisualItemCardProps) {
  const { closed, resourceView } = props.item.body
  if (!resourceView || closed) {
    return <VisualSpecCard {...props} />
  }
  const { projectKey, viewId } = resourceView
  return (
    <ResourceViewPanel
      target={props.target}
      place={{ projectKey }}
      viewId={viewId}
      shows="latest"
      framed={props.framed}
    />
  )
}

/** Its spec fetched whole if needed, validated, then drawn or explained. */
function VisualSpecCard({
  item,
  sessionId,
  target,
  workspaceRoot,
  framed,
  worktreeId,
  onOpenLink,
  readWorkspaceImage,
  viewReplies
}: VisualItemCardProps) {
  const state = useVisualSpec(item, { target, sessionId })
  const { viewId } = item.body
  const body = state.kind === 'ready' ? state.body : null
  const answers = useMemo(
    () => ({
      replyKey: viewReplyKey(structuredAgentSessionHostKey(target), sessionId, viewId),
      viewId,
      standing: body && viewInteractionState(body),
      surface: viewReplies
    }),
    [body, sessionId, target, viewId, viewReplies]
  )
  const title = visualItemTitle(item.body) ?? 'Visual'
  if (state.kind === 'loading') {
    return (
      <p role="status" className="native-chat-view-muted">
        {translate('components.chat.panels.visualLoading', 'Loading {{title}}…', { title })}
      </p>
    )
  }
  if (state.kind === 'failed') {
    return (
      <DecisionInWords item={item}>
        <p role="alert" className="native-chat-view-error">
          {translate(
            'components.chat.panels.visualLoadFailed',
            'Could not load {{title}}: {{message}}',
            { title, message: failureWords(state) }
          )}
        </p>
      </DecisionInWords>
    )
  }
  if (state.kind === 'invalid') {
    return (
      <DecisionInWords item={item}>
        <ViewSpecError title={title} errors={state.errors} source={state.source} />
      </DecisionInWords>
    )
  }
  return (
    <ViewCard
      spec={state.spec}
      viewId={viewId}
      workspaceRoot={workspaceRoot}
      closed={state.body.closed === true}
      answers={answers}
      {...(framed === undefined ? {} : { framed })}
      worktreeId={worktreeId}
      {...(onOpenLink ? { onOpenLink } : {})}
      {...(readWorkspaceImage ? { readWorkspaceImage } : {})}
    />
  )
}
