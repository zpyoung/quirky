import { translate } from '@/i18n/i18n'
import {
  SIDE_CHAT_COMMAND_NAMES,
  isSideChatCommand
} from '../../../../../shared/agent-session-fork-command'
import type { ChatForkActions } from '../session/use-chat-fork'
import type { ComposerCommand } from './composer-commands'

export function withForkCommandRows(
  commands: readonly ComposerCommand[],
  fork: ChatForkActions,
  working: boolean
): ComposerCommand[] {
  const unavailable =
    fork.unavailable ??
    (fork.pending
      ? translate('components.chat.fork.opening', 'Forking this chat…')
      : fork.latest === undefined
        ? working
          ? translate(
              'components.chat.fork.replyRunning',
              'Available when the first reply finishes.'
            )
          : translate(
              'components.chat.fork.noResponse',
              'Fork is available after the first finished reply.'
            )
        : null)
  const rows: ComposerCommand[] = []
  for (const name of ['fork', ...SIDE_CHAT_COMMAND_NAMES] as const) {
    // Keep a provider's command on an older host. On a capable host an explicitly picked skill can still run.
    if (
      !fork.supported &&
      commands.some((command) => command.kind !== 'host' && command.name === name)
    ) {
      continue
    }
    const side = name !== 'fork'
    rows.push({
      name,
      kind: 'host',
      forkCommand: true,
      description:
        unavailable ??
        (side
          ? translate(
              'components.chat.fork.sideDescription',
              'Ask a side question in a fork beside this chat'
            )
          : translate(
              'components.chat.fork.commandDescription',
              'Fork through the latest finished reply'
            )),
      ...(side
        ? {
            argumentHint: translate('components.chat.fork.questionHint', '<question>'),
            insertText: `/${name} `
          }
        : {}),
      ...(unavailable === null ? {} : { disabledReason: unavailable })
    })
  }
  return [
    ...rows,
    ...commands.filter(
      (command) =>
        command.kind === 'skill' ||
        (command.name !== 'fork' && !isSideChatCommand(command.name)) ||
        !rows.some((row) => row.name === command.name)
    )
  ]
}
