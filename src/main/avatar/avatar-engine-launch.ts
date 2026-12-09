import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { createAvatarToolServer, createBotToolServer } from './avatar-tool'
import type { AvatarGate } from './avatar-gate'
import { AVATAR_TOOL_FULL_NAME } from './avatar-launch-binding'

/**
 * Launch options that leave the avatar's Claude session with no built-in tools and exactly one
 * MCP server, the in-process `quirky` server. Holds an SDK server instance, so it lives in main.
 */
export type AvatarToolProfile = {
  tools: []
  /** The in-process `quirky` server, or none for a tool-free run such as a bot's tidy-up. */
  mcpServers: { quirky?: McpSdkServerConfigWithInstance }
  strictMcpConfig: true
  settingSources: []
}

export type AvatarToolsVerdict = { ok: true } | { ok: false; extra: string[]; missing: string[] }

/** Whether the avatar may run on this engine. v1 runs only on Claude: no other engine meets the probe. */
export function engineEligible(agent: string): boolean {
  return agent === 'claude'
}

/** A fresh profile for one launch of the avatar's session; each launch gets its own server instance. */
export function avatarToolProfile(
  sessionId: string,
  gate: Pick<AvatarGate, 'invoke' | 'endTurn'>
): AvatarToolProfile {
  return {
    tools: [],
    mcpServers: { quirky: createAvatarToolServer(sessionId, gate) },
    strictMcpConfig: true,
    settingSources: []
  }
}

/** A fresh profile for one launch of a bot chat: the same lockdown, over the bot catalog. */
export function botToolProfile(
  sessionId: string,
  gate: Pick<AvatarGate, 'invoke'>
): AvatarToolProfile {
  return {
    tools: [],
    mcpServers: { quirky: createBotToolServer(sessionId, gate) },
    strictMcpConfig: true,
    settingSources: []
  }
}

/** A profile with no tools at all, for a bot's tidy-up: Quirky writes the files from its reply. */
export function toolFreeProfile(): AvatarToolProfile {
  return { tools: [], mcpServers: {}, strictMcpConfig: true, settingSources: [] }
}

/**
 * The init probe: the tools Claude's `system/init` reports must be exactly the avatar's one tool.
 * A missing or malformed list fails, as does any extra tool.
 */
export function verifyAvatarTools(reportedTools: unknown): AvatarToolsVerdict {
  if (!Array.isArray(reportedTools)) {
    return { ok: false, extra: [], missing: [AVATAR_TOOL_FULL_NAME] }
  }
  const names = reportedTools.filter((name): name is string => typeof name === 'string')
  const extra = names.filter((name) => name !== AVATAR_TOOL_FULL_NAME)
  if (names.length !== reportedTools.length) {
    extra.push('<non-string tool entry>')
  }
  const missing = names.includes(AVATAR_TOOL_FULL_NAME) ? [] : [AVATAR_TOOL_FULL_NAME]
  return extra.length === 0 && missing.length === 0 ? { ok: true } : { ok: false, extra, missing }
}
