import { createElement } from 'react'
import { act, type ReactTestInstance } from 'react-test-renderer'
import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session-journal-types'
import { projectStructuredItemToNativeChat } from '../../../../src/shared/structured-agent-session-projection'
import type {
  AcceptedViewReply,
  ViewReply,
  ViewReplyResult
} from '../../../../src/shared/view-spec/view-interaction-types'
import { storedVisual } from '../../../../src/shared/view-spec/view-interaction.test-fixture'
import type { ViewSpec } from '../../../../src/shared/view-spec/view-spec-types'
import type { VisualRenderItem } from '../../../../src/shared/view-spec/visual-item-spec'
import { mountTree } from '../../test-support/mounted-react'
import type { RpcClient } from '../../transport/rpc-client'
import { hostNodes, textIn } from '../mobile-native-chat-message-row.test-fixture'
import { MobileNativeChatItemSourceContext } from '../mobile-native-chat-item-read'
import { MobileNativeChatMessage } from '../MobileNativeChatMessage'
import { MobileDecisionHostContext, type MobileDecisionHost } from './mobile-decision-host-context'
import { selectMobileDecisions } from './mobile-decision-items'

export function decisionItem(
  spec: ViewSpec,
  body: Partial<VisualRenderItem['body']> = {},
  item: Partial<AgentJournalRenderItem> = {}
): VisualRenderItem {
  const stored = { ...storedVisual(spec), ...body }
  return {
    itemId: 'item-1',
    revision: stored.version,
    sequence: 1,
    observedAt: 1,
    ...item,
    body: stored
  }
}

type Ask = {
  host: string
  reply: ViewReply
  operationId: string
  /** What the phone hears back; null when nothing proves the host took the answer. */
  settle: (result: ViewReplyResult | null) => Promise<void>
}

/** A paired host that answers a reply only when the test says so. */
export function decisionHost(hostKey = 'host-a', asks: Ask[] = []) {
  const connected: MobileDecisionHost = {
    hostKey,
    sessionId: 's1',
    surface: {
      support: 'supported',
      answer: (reply, operationId) =>
        new Promise((resolve) => {
          asks.push({
            host: hostKey,
            reply,
            operationId,
            settle: (result) => act(async () => resolve(result))
          })
        }),
      delivery: () => undefined
    },
    turnUndo: null,
    isWorking: false
  }
  const away = { ...connected, surface: { ...connected.surface, answer: null } }
  return { asks, connected, away }
}

export function acceptedReply(
  { reply, operationId }: Pick<Ask, 'reply' | 'operationId'>,
  actionLabel: string
): AcceptedViewReply {
  return {
    viewVersion: reply.expectedVersion,
    messageId: operationId,
    actionId: reply.actionId,
    actionLabel,
    fields: []
  }
}

type Shown = {
  item: VisualRenderItem
  host: MobileDecisionHost | null
  client?: RpcClient
  fontScale?: number
}

/** The transcript row a chat draws for the item, as the message list hands it over. */
function row({ item, host, client, fontScale }: Shown) {
  const message = projectStructuredItemToNativeChat(item)
  if (!message) {
    throw new Error('expected the item to have a transcript row')
  }
  return createElement(
    MobileNativeChatItemSourceContext.Provider,
    { value: client && host ? { client, sessionId: host.sessionId } : null },
    createElement(
      MobileDecisionHostContext.Provider,
      { value: host },
      createElement(MobileNativeChatMessage, {
        message,
        decision: selectMobileDecisions([item]).get(message.id),
        ...(fontScale ? { fontScale } : {})
      })
    )
  )
}

export function drawDecision(first: Shown) {
  let shown = first
  const renderer = mountTree(row(first))
  const { root } = renderer
  const pressables = (role: string) =>
    hostNodes(root, 'Pressable').filter((node) => node.props.accessibilityRole === role)
  const one = (nodes: ReactTestInstance[], name: string): ReactTestInstance => {
    if (nodes.length !== 1 || !nodes[0]) {
      throw new Error(`expected one ${name}, found ${nodes.length}`)
    }
    return nodes[0]
  }
  return {
    root,
    words: () => textIn(root).filter((text) => text !== ''),
    controls: () => [
      ...hostNodes(root, 'Pressable').filter((node) => node.props.accessibilityRole),
      ...hostNodes(root, 'TextInput')
    ],
    button: (label: string) =>
      one(
        pressables('button').filter((node) => node.props.accessibilityLabel === label),
        label
      ),
    choice: (label: string) =>
      one(
        [...pressables('radio'), ...pressables('checkbox')].filter((node) =>
          textIn(node).includes(label)
        ),
        label
      ),
    input: (question: string) =>
      one(
        hostNodes(root, 'TextInput').filter((node) => node.props.accessibilityLabel === question),
        question
      ),
    show: (next: Partial<Shown>) => {
      shown = { ...shown, ...next }
      return act(async () => renderer.update(row(shown)))
    }
  }
}

/** Presses as a finger does: a disabled control takes no press. */
export function tap(node: ReactTestInstance): void {
  if (!node.props.disabled) {
    act(() => node.props.onPress())
  }
}

export function type(node: ReactTestInstance, text: string): void {
  act(() => node.props.onChangeText(text))
}
