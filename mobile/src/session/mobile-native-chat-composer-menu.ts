import type { AgentSessionConversationCommand } from '../../../src/shared/agent-session-conversation-command'
import type { AgentSessionSlashCommand } from '../../../src/shared/agent-session-wire'
import { getNativeChatAgentProfile } from '../../../src/shared/native-chat-agent-profiles'
import {
  buildNativeChatPickerItems,
  type NativeChatPickerItem
} from '../../../src/shared/native-chat-picker-items'
import { sessionReportedSkills } from '../../../src/shared/native-chat-slash-commands'
import { structuredSessionSlashCommands } from '../../../src/shared/structured-agent-session-composer'
import { tuiAgentDisplayName } from '../../../src/shared/tui-agent-display-names'
import { getMobileNativeChatCommands } from './mobile-native-chat-send-classification'

// Why: the menu is a plain ScrollView right above a streaming transcript, so it mounts a bounded
// number of rows; typing narrows the rest.
const MENU_ROWS_PER_GROUP = 10

export type MobileComposerStructuredCatalog = {
  /** What the session reported for its `/` menu; undefined until read or on an older host. */
  reported: readonly AgentSessionSlashCommand[] | undefined
  conversationCommands: readonly AgentSessionConversationCommand[]
  /** The host merges the shared skill catalog and translates picks, so a skill is `/name` on every
   *  engine. Absent on an older host, which keeps each engine's own sigil. */
  sharedSkills?: boolean
}

type SlashMenuInput = {
  agent: string | null
  structured: MobileComposerStructuredCatalog | undefined
  query: string
}

/**
 * The `/` menu, built by the same rules as desktop's. A structured chat offers the host's commands,
 * then the session's own commands and skills once it reported them; a terminal-backed chat keeps its
 * curated commands and no skills.
 */
function slashItems(
  { agent, structured, query }: SlashMenuInput,
  limit: number
): NativeChatPickerItem[] {
  if (!agent) {
    return []
  }
  const reported = structured?.reported
  const commands = structured
    ? structuredSessionSlashCommands(agent, structured.conversationCommands, reported)
    : getMobileNativeChatCommands(agent)
  const skillSigil = structured?.sharedSkills
    ? '/'
    : (getNativeChatAgentProfile(agent)?.skillPrefix ?? '/')
  return buildNativeChatPickerItems(
    commands,
    [],
    query,
    skillSigil,
    reported ? sessionReportedSkills(reported) : [],
    limit
  )
}

/** The rows the menu draws for a query: each group capped, since typing narrows the rest. */
export function mobileComposerSlashItems(input: SlashMenuInput): NativeChatPickerItem[] {
  return slashItems(input, MENU_ROWS_PER_GROUP)
}

/** Every skill the chat can invoke, as typed, by the menu's own rules but uncapped. */
export function mobileComposerSkillTokens(
  input: Omit<SlashMenuInput, 'query'>
): ReadonlySet<string> {
  return new Set(
    slashItems({ ...input, query: '' }, Infinity).flatMap((item) =>
      item.kind === 'skill' ? [item.token] : []
    )
  )
}

/** The menu narrowed to one kind, as the + sheet's Skills and Commands rows open it. A chat at rest
 *  may report its skills as plain commands, so a narrowing that leaves nothing shows everything. */
export function narrowedMenuItems(
  items: NativeChatPickerItem[],
  kind: NativeChatPickerItem['kind'] | null
): NativeChatPickerItem[] {
  const narrowed = kind ? items.filter((item) => item.kind === kind) : []
  return narrowed.length > 0 ? narrowed : items
}

/** The skill a draft leads with: a known skill token and a space. */
export function leadingSkillToken(draft: string, skillTokens: ReadonlySet<string>): string | null {
  const space = draft.indexOf(' ')
  if (space <= 0) {
    return null
  }
  const token = draft.slice(0, space)
  return skillTokens.has(token) ? token : null
}

/** An edit that cuts into the leading skill removes all of it: it is one unit, as desktop's
 *  skill pill is. Any other edit passes through as typed. */
export function draftAfterSkillEdit(previous: string, next: string, skillToken: string): string {
  const lead = `${skillToken} `
  if (next.startsWith(lead)) {
    return next
  }
  const rest = previous.slice(lead.length)
  return next.length < previous.length && next.endsWith(rest) ? rest : next
}

type SkillRow = Extract<NativeChatPickerItem, { kind: 'skill' }>

/** What a unified catalog skill row says beside its name; empty for a row the engine reported. */
export type MobileSkillRowMarkers = {
  sourceLabel: string | null
  /** The clash tag, or null when no other skill shares the name. */
  clashLabel: string | null
  clashPaths: readonly string[]
  pickToUse: boolean
}

export function mobileSkillRowMarkers(row: SkillRow): MobileSkillRowMarkers {
  const copies = row.clash?.paths.length ?? 0
  return {
    sourceLabel: row.source?.label ?? null,
    clashLabel: row.clash ? `${Math.max(copies, 2)} copies · this engine's runs` : null,
    clashPaths: row.clash?.paths ?? [],
    pickToUse: row.pickToUse === true
  }
}

export type MobileComposerMenuNotes = {
  pickToUse: string | null
  pending: string | null
}

const NO_NOTES: MobileComposerMenuNotes = { pickToUse: null, pending: null }

/** The copy above the skills when an engine can't load shared skills on its own. */
export function pickToUseNote(engineName: string): string {
  return `${engineName} can't load shared skills on its own. Picking one sends the agent a pointer to its SKILL.md; the agent won't choose shared skills by itself.`
}

/** The copy above the skills when this version of the engine is too old to load them. */
export function pickToUseVersionNote(engineName: string): string {
  return `This ${engineName} version can't load shared skills. Update it to use them without picking.`
}

/** The copy below the skills when the inventory moved on since this chat's engine started. */
export function pendingSkillChangesNote(
  reported: readonly AgentSessionSlashCommand[]
): string | null {
  const names = (pending: 'added' | 'removed'): string[] =>
    reported.flatMap((entry) =>
      entry.kind === 'skill' && entry.pending === pending ? [entry.name] : []
    )
  const added = names('added')
  const removed = names('removed')
  const count = added.length + removed.length
  if (count === 0) {
    return null
  }
  const parts = [
    ...(added.length > 0 ? [`${added.join(', ')} added`] : []),
    ...(removed.length > 0 ? [`${removed.join(', ')} no longer shared`] : [])
  ]
  const lead =
    count === 1
      ? "1 skill change applies on this chat's next start"
      : `${count} skill changes apply on this chat's next start`
  return `${lead}: ${parts.join(', ')}.`
}

/** The notes the menu draws around its skill rows; none unless a skill row is showing. */
export function mobileComposerMenuNotes(input: {
  agent: string | null
  structured: MobileComposerStructuredCatalog | undefined
  rows: readonly (NativeChatPickerItem | { kind: 'file' })[]
}): MobileComposerMenuNotes {
  const skills = input.rows.filter((row): row is SkillRow => row.kind === 'skill')
  if (skills.length === 0 || !input.agent) {
    return NO_NOTES
  }
  const engineName = tuiAgentDisplayName(input.agent) ?? input.agent
  const versionGated = input.structured?.reported?.some(
    (entry) => entry.kind === 'skill' && entry.pickToUseReason === 'cli-version'
  )
  return {
    pickToUse: skills.some((row) => row.pickToUse)
      ? versionGated
        ? pickToUseVersionNote(engineName)
        : pickToUseNote(engineName)
      : null,
    pending: input.structured?.reported ? pendingSkillChangesNote(input.structured.reported) : null
  }
}
