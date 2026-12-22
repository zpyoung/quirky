import { act, type ReactTestInstance } from 'react-test-renderer'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'

/** A transcript row with id `u1` for yours and `a1` for any other role, unless `fields` says. */
export function chatMessage(
  role: NativeChatMessage['role'],
  blocks: NativeChatMessage['blocks'],
  fields: Partial<NativeChatMessage> = {}
): NativeChatMessage {
  return {
    id: role === 'user' ? 'u1' : 'a1',
    role,
    blocks,
    timestamp: null,
    source: 'transcript',
    ...fields
  }
}

export function proseMessage(
  role: NativeChatMessage['role'],
  text: string,
  fields: Partial<NativeChatMessage> = {}
): NativeChatMessage {
  return chatMessage(role, [{ type: 'text', text }], fields)
}

export function hostNodes(node: ReactTestInstance, type: string): ReactTestInstance[] {
  return node.findAll((child) => String(child.type) === type)
}

/** Each Text element's own words, leaving out whatever is nested in it. */
export function textIn(node: ReactTestInstance): string[] {
  return hostNodes(node, 'Text').map((text) =>
    text.children
      .flatMap((part) =>
        typeof part === 'string' || typeof part === 'number' ? [String(part)] : []
      )
      .join('')
  )
}

export function pressableWithText(root: ReactTestInstance, label: string): ReactTestInstance {
  return root.find((node) => String(node.type) === 'Pressable' && textIn(node).includes(label))
}

export function toolRunHeader(root: ReactTestInstance): ReactTestInstance {
  return root.find(
    (node) => String(node.type) === 'Pressable' && node.props.accessibilityLiveRegion === 'polite'
  )
}

export function press(node: ReactTestInstance): void {
  act(() => {
    node.props.onPress()
  })
}
