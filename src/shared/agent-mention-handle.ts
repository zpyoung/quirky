// The short handle one agent pings another by: `@neon` to agents and the CLI, `@@neon` in the composer. Shared so the host that allocates handles,
// the composer that completes them and the CLI that sends to them agree on one format.

import { MARINE_CREATURES } from './marine-creatures'
import { TUI_AGENT_DISPLAY_NAMES } from './tui-agent-display-names'
import {
  ORCHESTRATION_AGENT_NAME_GROUPS,
  ORCHESTRATION_FIXED_GROUP_NAMES
} from './orchestration-agent-name-groups'

export const AGENT_MENTION_HANDLE_MIN_LENGTH = 2
export const AGENT_MENTION_HANDLE_MAX_LENGTH = 24

const HANDLE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

const ROLE_WORDS = [
  'user',
  'me',
  'you',
  'here',
  'everyone',
  'quirky',
  'coordinator',
  'run',
  'dispatch'
]

/**
 * Names a handle may never take, because a reader would take them for something else: every
 * orchestration group address, every agent id Quirky launches, and words that read as a role.
 */
export const RESERVED_AGENT_MENTION_HANDLES: ReadonlySet<string> = new Set([
  ...ORCHESTRATION_FIXED_GROUP_NAMES,
  ...ORCHESTRATION_AGENT_NAME_GROUPS,
  ...Object.keys(TUI_AGENT_DISPLAY_NAMES),
  ...ROLE_WORDS
])

export type AgentMentionHandleProblem = 'format' | 'reserved'

function canonicalForm(input: string): string {
  const trimmed = input.trim()
  return trimmed.replace(/^@@?/, '').toLowerCase()
}

/** Why `input` cannot be a handle, or null when it can. */
export function agentMentionHandleProblem(input: string): AgentMentionHandleProblem | null {
  const handle = canonicalForm(input)
  if (
    handle.length < AGENT_MENTION_HANDLE_MIN_LENGTH ||
    handle.length > AGENT_MENTION_HANDLE_MAX_LENGTH ||
    !HANDLE_PATTERN.test(handle)
  ) {
    return 'format'
  }
  return RESERVED_AGENT_MENTION_HANDLES.has(handle) ? 'reserved' : null
}

/** The handle `input` names (`@@neon`, `@Neon` and `neon` all name `neon`), or null when it names none. */
export function normalizeAgentMentionHandle(input: string): string | null {
  return agentMentionHandleProblem(input) === null ? canonicalForm(input) : null
}

/** A stored value as a handle: exactly canonical, or null so a value this build rejects is ignored. */
export function readAgentMentionHandle(value: unknown): string | null {
  return typeof value === 'string' && normalizeAgentMentionHandle(value) === value ? value : null
}

/** Single words short enough to type after `@`. */
export const AGENT_MENTION_HANDLE_POOL: readonly string[] = [
  ...new Set(MARINE_CREATURES.map((name) => name.toLowerCase()))
].filter((name) => /^[a-z]{3,10}$/.test(name) && !RESERVED_AGENT_MENTION_HANDLES.has(name))

/**
 * An untaken handle, picked at random so new chats don't march down the list together. Once every
 * base name is taken the pool repeats as `name-2`, then `name-3`.
 */
export function selectAgentMentionHandle(
  taken: ReadonlySet<string>,
  random: () => number = Math.random
): string {
  for (let tier = 1; ; tier += 1) {
    const available = AGENT_MENTION_HANDLE_POOL.map((name) =>
      tier === 1 ? name : `${name}-${tier}`
    ).filter((name) => !taken.has(name))
    if (available.length > 0) {
      return available[Math.min(available.length - 1, Math.floor(random() * available.length))]
    }
  }
}
