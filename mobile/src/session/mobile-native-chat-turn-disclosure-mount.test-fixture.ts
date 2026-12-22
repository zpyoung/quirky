import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { mountHook } from '../test-support/mounted-react'
import { useMobileNativeChatTurnDisclosure } from './use-mobile-native-chat-turn-disclosure'

type Args = Parameters<typeof useMobileNativeChatTurnDisclosure>[0]
type Props = Omit<Args, 'isWorking' | 'scopeKey'> & Partial<Pick<Args, 'isWorking' | 'scopeKey'>>

export function textRow(
  role: NativeChatMessage['role'],
  id: string,
  text: string = id
): NativeChatMessage {
  return { id, role, blocks: [{ type: 'text', text }], timestamp: null, source: 'transcript' }
}

/** Mounts the disclosure hook on a working turn of tab `a`; each `show` states the whole props. */
export function mountDisclosure(initial: Props) {
  const withDefaults = ({
    isWorking = true,
    scopeKey = 'host\0worktree\0tab-a',
    ...rest
  }: Props): Args => ({ ...rest, isWorking, scopeKey })
  const hook = mountHook(useMobileNativeChatTurnDisclosure, withDefaults(initial))
  return {
    get disclosure() {
      return hook.current
    },
    renders: hook.renders,
    show: (props: Props) => hook.rerender(withDefaults(props)),
    unmount: () => hook.unmount(),
    rows: (messages: readonly NativeChatMessage[]) =>
      messages.map((message, index) => hook.current.resolveRow(index, message))
  }
}
