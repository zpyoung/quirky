import type {
  AgentJournalMessageItem,
  AgentJournalSkillRef
} from '../../../shared/agent-session-journal-types'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session-wire'
import type {
  NativeChatSkillEngine,
  SharedSkillLaunch,
  SharedSkillUse,
  SharedSkillViewEntry
} from '../../../shared/native-chat-shared-skills'
import { findSharedSkillEntryByPath, sharedSkillRowPath } from './shared-skill-catalog'

type SendForm = 'slash' | 'codex' | 'pointer'

type PickedSkill = { ref: AgentJournalSkillRef; entry: SharedSkillViewEntry }

type LeadingToken = { picked: PickedSkill; start: number; end: number }

const NAME_CONTINUATION = /[\w:-]/u

function formFor(input: {
  engine: NativeChatSkillEngine
  entry: SharedSkillViewEntry
  launch: SharedSkillLaunch
  engineCommands: readonly AgentSessionSlashCommand[] | null
  mustPrependContext: boolean
}): SendForm {
  const { engine, entry, launch, engineCommands, mustPrependContext } = input
  if (entry.state === 'pickToUse') {
    return 'pointer'
  }
  if (engine === 'codex') {
    return entry.state === 'delivered' && launch.deliveryRefused ? 'pointer' : 'codex'
  }
  if (mustPrependContext) {
    return 'pointer'
  }
  if (engine === 'claude' || engine === 'pi') {
    return 'slash'
  }
  return engineCommands?.some((command) => command.name === entry.engineName) === true
    ? 'slash'
    : 'pointer'
}

/** The picked skill the text opens with: `/<name>` or `$<name>`, ended by a character a skill
 *  name cannot continue with. */
function leadingToken(text: string, picks: readonly PickedSkill[]): LeadingToken | null {
  const start = text.length - text.trimStart().length
  const sigil = text.charAt(start)
  if (sigil !== '/' && sigil !== '$') {
    return null
  }
  for (const picked of picks) {
    const end = start + 1 + picked.ref.name.length
    if (text.startsWith(picked.ref.name, start + 1) && !NAME_CONTINUATION.test(text.charAt(end))) {
      return { picked, start, end }
    }
  }
  return null
}

function pointerText(entries: readonly SharedSkillViewEntry[]): string {
  return entries
    .map(
      (entry) =>
        `The owner picked the skill "${entry.skill.displayName}". Read ${entry.skill.skillFilePath} and follow its instructions for this request.`
    )
    .join('\n')
}

/**
 * What the engine receives for a send that picked skills; `body`, the journal's copy, is never
 * changed. Each picked skill that is in the chat's skill view is handed over the way its engine
 * can use it: Claude, pi and any engine that lists the skill take the slash form with the
 * engine's own name; Codex takes `$<name>` with the file it loaded, so its turn input names the
 * skill; a skill the engine cannot load, or any slash form that would be preceded by text
 * (`mustPrependContext`), becomes a pointer: the leading token is dropped and a block naming the
 * SKILL.md path is added for the agent. A ref in no view entry is left as it is. `used` lists each
 * skill the send picked, once. `runsAsSlashCommand` is set when the text now opens with a slash
 * command the engine runs by itself, which nothing may be put ahead of.
 */
export function translateSharedSkillSend(input: {
  engine: NativeChatSkillEngine
  body: AgentJournalMessageItem
  launch: SharedSkillLaunch | undefined
  engineCommands: readonly AgentSessionSlashCommand[] | null
  mustPrependContext: boolean
}): { body: AgentJournalMessageItem; used: SharedSkillUse[]; runsAsSlashCommand?: true } {
  const { engine, body, launch, engineCommands, mustPrependContext } = input
  if (!launch || !body.skills || body.skills.length === 0) {
    return { body, used: [] }
  }
  const { view } = launch
  const picks = body.skills.flatMap((ref): PickedSkill[] => {
    const entry = findSharedSkillEntryByPath(view, ref.path)
    return entry ? [{ ref, entry }] : []
  })
  if (picks.length === 0) {
    return { body, used: [] }
  }
  const uniqueEntries = [...new Set(picks.map(({ entry }) => entry))]
  const used = uniqueEntries.map((entry): SharedSkillUse => ({
    name: entry.skill.displayName,
    path: sharedSkillRowPath(view, entry),
    source: entry.skill.source,
    origin: 'picked'
  }))

  const textIndex = body.blocks.findIndex((block) => block.type === 'text')
  const original = body.blocks[textIndex]
  const textBlock = original?.type === 'text' ? original : undefined
  const text = textBlock?.text ?? ''
  const leading = leadingToken(text, picks)
  const forms = new Map(
    uniqueEntries.map((entry) => [
      entry,
      formFor({ engine, entry, launch, engineCommands, mustPrependContext })
    ])
  )
  const leadingForm = leading ? forms.get(leading.picked.entry) : undefined

  let nextText = text
  if (leading && leadingForm === 'slash') {
    nextText = `${text.slice(0, leading.start)}/${leading.picked.entry.engineName}${text.slice(leading.end)}`
  } else if (leading && leadingForm === 'codex') {
    nextText = `${text.slice(0, leading.start)}$${leading.picked.entry.engineName}${text.slice(leading.end)}`
  } else if (leading) {
    nextText = `${text.slice(0, leading.start)}${text.slice(leading.end).trimStart()}`
  }

  // a pointer entry that is not the leading token still has its words in the text, so only the
  // block is added
  const pointers = uniqueEntries.filter((entry) => forms.get(entry) === 'pointer')
  const blocks = [...body.blocks]
  const replacement: AgentJournalMessageItem['blocks'] = []
  if (textBlock && nextText.trim().length > 0) {
    replacement.push({ ...textBlock, text: nextText })
  }
  if (pointers.length > 0) {
    replacement.push({ type: 'text' as const, text: pointerText(pointers) })
  }
  blocks.splice(textIndex === -1 ? 0 : textIndex, textIndex === -1 ? 0 : 1, ...replacement)

  const entryByRef = new Map(picks.map(({ ref, entry }) => [ref, entry]))
  const skills = body.skills.flatMap((ref): AgentJournalSkillRef[] => {
    const entry = entryByRef.get(ref)
    const form = entry ? forms.get(entry) : undefined
    if (!entry || form === undefined || form === 'slash') {
      return [ref]
    }
    return form === 'pointer'
      ? []
      : [{ name: entry.engineName, path: entry.enginePath ?? entry.skill.skillFilePath }]
  })
  const { skills: _journaled, ...rest } = body
  return {
    body: { ...rest, blocks, ...(skills.length > 0 ? { skills } : {}) },
    used,
    ...(leading && leadingForm === 'slash' ? { runsAsSlashCommand: true as const } : {})
  }
}
