import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../src/shared/agent-chat-permission-mode'
import type { SessionOptionDescriptor } from '../../../src/shared/native-chat-session-options'

/** The options with the permission picker narrowed to the choices this phone may offer. */
export function withPermissionChoices(
  descriptors: readonly SessionOptionDescriptor[],
  offered: (value: string, current: string | undefined) => boolean
): SessionOptionDescriptor[] {
  return descriptors.map((descriptor) => {
    if (
      descriptor.id !== AGENT_CHAT_PERMISSION_MODE_OPTION_ID ||
      descriptor.kind.type !== 'select'
    ) {
      return descriptor
    }
    const { kind } = descriptor
    return {
      ...descriptor,
      kind: {
        ...kind,
        choices: kind.choices.filter(({ value }) => offered(value, kind.currentValue))
      }
    }
  })
}
