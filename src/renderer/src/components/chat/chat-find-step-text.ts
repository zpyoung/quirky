import {
  describeToolInput,
  formatToolInput,
  toolInputCommand
} from '../../../../shared/native-chat-tool-summary'
import { nativeChatFullCommand } from '../../../../shared/native-chat-tool-input-text'
import { nativeChatApprovalSubject } from '../../../../shared/native-chat-resolution-receipt'
import type { RenderItemOf } from './chat-turns'
import type { ChatTranscriptSource } from './chat-transcript-plan'

/** A part of a step that find searches. The element that draws it carries the same name in
 *  `data-chat-find-field`, so a hit maps back to the text the reader sees. */
export type ChatFindStepField =
  | 'name'
  | 'arg'
  | 'command'
  | 'output'
  | 'text'
  | 'decision'
  | 'subject'

/** What one work run step displays, open or folded, as find reads it. */
export type ChatFindStepText = {
  key: string
  fields: readonly { field: ChatFindStepField; text: string }[]
}

/** Whether a field draws inside the step's own disclosure, so showing it opens the step as
 *  well as its run. */
export function chatFindFieldInDetail(field: ChatFindStepField): boolean {
  return field === 'command' || field === 'output' || field === 'text'
}

/** A call step's label, argument and full command, exactly as its row draws them. */
export type ChatWorkRunCallText = {
  name: string
  /** Absent when it would repeat the label. */
  arg: string | null
  /** The shell command line a command call ran, else the call's whole input. */
  command: string
  /** Whether `command` is a shell command line rather than the input itself. */
  shell: boolean
}

function inputDescription(input: unknown): string | null {
  if (input && typeof input === 'object' && 'description' in input) {
    const { description } = input
    return typeof description === 'string' && description.trim() !== '' ? description : null
  }
  return null
}

/** The text a call step draws: its description or tool name, its argument, and its command,
 *  which for a shell call is the command line it ran rather than its input's JSON. */
export function chatWorkRunCallText(name: string, input: unknown): ChatWorkRunCallText {
  const label = inputDescription(input) ?? name
  const arg = describeToolInput(input)
  const shellCommand = toolInputCommand(input) === null ? null : nativeChatFullCommand(input)
  return {
    name: label,
    arg: arg && arg !== label ? arg : null,
    command: shellCommand ?? formatToolInput(input),
    shell: shellCommand !== null
  }
}

/** The output a call step draws: the full output once loaded, else the bounded head. */
export function chatWorkRunCallOutput(
  call: RenderItemOf<'tool-call'>,
  loadedOutput: string | undefined
): string {
  return loadedOutput ?? call.body.output?.head ?? ''
}

/** Words a step draws that come from translations rather than the journal. */
export type ChatFindStepWords = {
  approvalDecision: (body: RenderItemOf<'approval'>['body']) => string
}

type Field = ChatFindStepText['fields'][number]

function present(field: ChatFindStepField, text: string | null | undefined): Field[] {
  return text ? [{ field, text }] : []
}

/**
 * The searchable text of the step drawn from `source`: a call's label, argument, command and
 * available output; a thought's text; a skill's name; an answered approval's decision and
 * subject. Null for a source no run draws as a step, or one that draws nothing.
 */
export function chatFindStepText(
  key: string,
  source: ChatTranscriptSource | undefined,
  loadedOutput: string | undefined,
  words: ChatFindStepWords
): ChatFindStepText | null {
  let fields: Field[] = []
  if (source?.kind === 'call') {
    const { call } = source
    const text = chatWorkRunCallText(call.body.name, call.body.input)
    fields = [
      ...present('name', text.name),
      ...present('arg', text.arg),
      ...present('command', text.command),
      ...present('output', chatWorkRunCallOutput(call, loadedOutput))
    ]
  } else if (source?.kind === 'block') {
    const { block } = source
    if (block.type === 'reasoning') {
      fields = present('text', block.text)
    } else if (block.type === 'skill-use') {
      fields = present('name', block.item.body.name)
    } else if (block.type === 'ask') {
      const { body } = block.item
      if (body.kind === 'approval' && body.resolution.state !== 'pending') {
        fields = [
          ...present('decision', words.approvalDecision(body)),
          ...present('subject', nativeChatApprovalSubject(body))
        ]
      }
    }
  }
  return fields.length > 0 ? { key, fields } : null
}

/** What a step's text depends on, so a cached copy is reused until the step's revision moves. */
function stepRevision(source: ChatTranscriptSource | undefined): unknown {
  if (source?.kind === 'call') {
    return source.call.revision
  }
  if (source?.kind !== 'block') {
    return undefined
  }
  const { block } = source
  switch (block.type) {
    case 'reasoning':
      return block.text
    case 'skill-use':
    case 'ask':
      return block.item.revision
    default:
      return undefined
  }
}

type CachedStepText = {
  revision: unknown
  loadedOutput: string | undefined
  text: ChatFindStepText | null
}

/** `chatFindStepText`, kept per step key and rebuilt only when that step's revision or loaded
 *  output changes. */
export function createChatFindStepTextCache(
  words: ChatFindStepWords
): (
  key: string,
  source: ChatTranscriptSource | undefined,
  loadedOutput: string | undefined
) => ChatFindStepText | null {
  const cache = new Map<string, CachedStepText>()
  return (key, source, loadedOutput) => {
    const revision = stepRevision(source)
    const cached = cache.get(key)
    if (cached && cached.revision === revision && cached.loadedOutput === loadedOutput) {
      return cached.text
    }
    const text = chatFindStepText(key, source, loadedOutput, words)
    cache.set(key, { revision, loadedOutput, text })
    return text
  }
}
