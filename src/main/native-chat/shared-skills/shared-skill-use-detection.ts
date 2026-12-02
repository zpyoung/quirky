import type { AgentJournalItemBody } from '../../../shared/agent-session-journal-types'
import type {
  NativeChatSkillEngine,
  SharedSkillLaunch,
  SharedSkillUse,
  SharedSkillViewEntry
} from '../../../shared/native-chat-shared-skills'
import {
  sharedSkillBundleLinkPaths,
  sharedSkillEntryPaths,
  sharedSkillRowPath
} from './shared-skill-catalog'

const PATH_CONTINUATION = /[\w.-]/u

const CLAUDE_SKILL_TOOL = 'Skill'

function agentUse(launch: SharedSkillLaunch, entry: SharedSkillViewEntry): SharedSkillUse {
  return {
    name: entry.skill.displayName,
    path: sharedSkillRowPath(launch.view, entry),
    source: entry.skill.source,
    origin: 'agent'
  }
}

function serializedInput(input: unknown): string {
  if (typeof input === 'string') {
    return input
  }
  try {
    return JSON.stringify(input) ?? ''
  } catch {
    return ''
  }
}

function mentionsPath(text: string, path: string): boolean {
  for (let at = text.indexOf(path); at !== -1; at = text.indexOf(path, at + 1)) {
    if (!PATH_CONTINUATION.test(text.charAt(at + path.length))) {
      return true
    }
  }
  return false
}

function claudeSkillName(input: unknown): string | null {
  if (typeof input !== 'object' || input === null || !('skill' in input)) {
    return null
  }
  const { skill } = input
  return typeof skill === 'string' && skill.trim() !== '' ? skill.trim().replace(/^\//, '') : null
}

/**
 * The skill a tool call ran, when the call is one: Claude's `Skill` tool naming a skill in the
 * chat's view, or on any other engine a call whose input mentions a view skill's SKILL.md (a
 * copy, the file the engine loaded, or its link in the chat's bundle). Null for everything else.
 * A skill's use is judged per call; the host keeps it to one row per turn.
 */
export function detectSkillUse(input: {
  engine: NativeChatSkillEngine
  item: AgentJournalItemBody
  launch: SharedSkillLaunch | undefined
}): SharedSkillUse | null {
  const { engine, item, launch } = input
  if (!launch || item.kind !== 'tool-call') {
    return null
  }
  if (engine === 'claude') {
    if (item.name !== CLAUDE_SKILL_TOOL) {
      return null
    }
    const name = claudeSkillName(item.input)
    const entry = name
      ? launch.view.entries.find((candidate) => candidate.engineName === name)
      : undefined
    return entry ? agentUse(launch, entry) : null
  }
  const text = serializedInput(item.input)
  if (text === '') {
    return null
  }
  const entry = launch.view.entries.find((candidate) =>
    [...sharedSkillEntryPaths(candidate), ...sharedSkillBundleLinkPaths(launch, candidate)].some(
      (path) => mentionsPath(text, path)
    )
  )
  return entry ? agentUse(launch, entry) : null
}

/** Whether a call is Claude's own skill tool, whose row a matched `skill-use` item replaces. */
export function isClaudeSkillToolCall(
  engine: NativeChatSkillEngine,
  item: AgentJournalItemBody
): boolean {
  return engine === 'claude' && item.kind === 'tool-call' && item.name === CLAUDE_SKILL_TOOL
}
