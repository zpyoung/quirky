import { translate } from '@/i18n/i18n'
import type { AgentSessionConversationCommand } from '../../../../../shared/agent-session-conversation-command'
import type { AgentSessionSlashCommand } from '../../../../../shared/agent-session-wire'

/**
 * One entry of the `/` list. A `host` command (compact, clear) is run by the surrounding view through
 * `onRunCommand`; a `command` or `skill` is the agent's own and goes into the message as a pill.
 */
export type ComposerCommand = {
  name: string
  kind: 'host' | 'command' | 'skill'
  description?: string
  argumentHint?: string
  /** A host command that fills this text into the composer instead of acting when picked. */
  insertText?: string
}

/** What `/brainstorm` starts from, and the text picking it leaves in the composer. */
const BRAINSTORM_COMMAND = 'brainstorm'
const BRAINSTORM_PREFIX = `/${BRAINSTORM_COMMAND} `

function hostCommandDescription(name: AgentSessionConversationCommand): string {
  return name === 'clear'
    ? translate('components.chat.composer.commandClear', 'Start over with an empty context')
    : translate(
        'components.chat.composer.commandCompact',
        'Summarize the conversation to free up context'
      )
}

/** Builds the `/` list from what the session controller reports; host commands come first. */
export function composerCommandsFor(source: {
  conversationCommands?: readonly AgentSessionConversationCommand[]
  sessionCommands?: readonly AgentSessionSlashCommand[]
  /** The chat's host serves brainstorms, so `/brainstorm` is offered. */
  brainstorm?: boolean
}): ComposerCommand[] {
  const host = (source.conversationCommands ?? []).map((name): ComposerCommand => ({
    name,
    kind: 'host',
    description: hostCommandDescription(name)
  }))
  if (source.brainstorm === true) {
    host.push({
      name: BRAINSTORM_COMMAND,
      kind: 'host',
      description: translate(
        'components.chat.composer.commandBrainstorm',
        'Start a brainstorm in this chat'
      ),
      argumentHint: translate('components.chat.composer.commandBrainstormHint', '<idea>'),
      insertText: BRAINSTORM_PREFIX
    })
  }
  const hostNames = new Set(host.map((command) => command.name))
  const agent = (source.sessionCommands ?? [])
    .filter((command) => !hostNames.has(command.name))
    .map((command): ComposerCommand => ({
      name: command.name,
      kind: command.kind,
      ...(command.description === undefined ? {} : { description: command.description }),
      ...(command.argumentHint === undefined ? {} : { argumentHint: command.argumentHint })
    }))
  return [...host, ...agent]
}

/**
 * The idea a submit starts a brainstorm from: the text after `/brainstorm `, or the whole text in
 * a new brainstorm chat that is still waiting for its idea. Null when the submit is an ordinary
 * message, including `/brainstorm ` with no idea after it.
 */
export function brainstormIdeaFrom(text: string, awaitingIdea: boolean): string | null {
  const body = text.startsWith(BRAINSTORM_PREFIX) ? text.slice(BRAINSTORM_PREFIX.length) : text
  const idea = body.trim()
  if (idea === '' || (body === text && !awaitingIdea)) {
    return null
  }
  return idea
}

/** The `/` commands the composer handles itself; picking one acts at once instead of being sent. */
export type PickerCommandName = 'model' | 'effort' | 'mode'

export type LocalCommandName = PickerCommandName | 'stop' | 'switch'

export type LocalCommand = { name: LocalCommandName; description: string }

export function localCommands(): readonly LocalCommand[] {
  return [
    {
      name: 'model',
      description: translate('components.chat.composer.commandModel', 'Switch model')
    },
    {
      name: 'effort',
      description: translate('components.chat.composer.commandEffort', 'Set effort')
    },
    {
      name: 'mode',
      description: translate('components.chat.composer.commandMode', 'Choose permission mode')
    },
    {
      name: 'stop',
      description: translate('components.chat.composer.commandStop', 'Stop the running turn')
    },
    {
      name: 'switch',
      description: translate('components.chat.composer.commandSwitch', 'Switch engine')
    }
  ]
}

const SWITCH_ARGUMENT_QUERY = /^switch[ \t]+(\S*)$/

/** What was typed after `/switch `, or null when the slash query is not a `/switch` argument. */
export function switchArgumentQuery(slashQuery: string): string | null {
  return SWITCH_ARGUMENT_QUERY.exec(slashQuery)?.[1] ?? null
}

const PICKER_COMMAND_PATTERN = /^\/(model|effort|mode)(?:[ \t]+(\S.*))?$/

/**
 * Reads a whole-draft `/model`, `/effort` or `/mode`, with or without an argument. Anything else,
 * including a multi-line draft or another command that merely starts with those letters, is a message.
 */
export function parsePickerCommand(
  text: string
): { command: PickerCommandName; argument: string | null } | null {
  const found = PICKER_COMMAND_PATTERN.exec(text.trim())
  const [, name, argument] = found ?? []
  if (name !== 'model' && name !== 'effort' && name !== 'mode') {
    return null
  }
  return { command: name, argument: argument?.trim() ?? null }
}
