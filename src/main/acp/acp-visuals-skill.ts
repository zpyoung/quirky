// How each ACP agent loads Quirky's skills (the chat-visuals plugin and the chat's shared-skill
// bundle) for one launch, without touching the user's own config: ACP itself has no way to hand an
// agent a skill.

import { isStableCliVersionFrom } from '../agent-cli-version-probe'
import type { SharedSkillBundle } from '../../shared/native-chat-shared-skills'
import type { NativeChatVisualsSkillLocation } from '../native-chat/native-chat-visuals-skill-location'

export type AcpVisualsSkillInput = {
  /** Quirky's own skills; null when the chat has no visuals. */
  skill: NativeChatVisualsSkillLocation | null
  /** The chat's shared-skill bundle; null when nothing is delivered through it. */
  bundle: SharedSkillBundle | null
  /** The `--version` the launch's binary printed; null when it printed none. */
  version: string | null
  /** What the child will see: its inherited environment with the launch's laid over it. */
  env: Readonly<Record<string, string>>
}

/** What a launch adds so the agent finds the skills: plugin folders the agent's args name, and/or
 *  variables laid over its environment. */
export type AcpVisualsSkillLaunch = {
  pluginDirs?: string[]
  env?: Record<string, string>
}

/** Null: this launch can't load the skills, so the chat starts without visuals or shared skills. */
export type AcpVisualsSkillLoader = (
  input: AcpVisualsSkillInput
) => Promise<AcpVisualsSkillLaunch | null>

// Why 1.0.44: the oldest release checked that has `agent --plugin-dir`; an unknown flag stops Grok.
const GROK_PLUGIN_DIR_FIRST_VERSION = '1.0.44'

function pluginDirsOf({ skill, bundle }: AcpVisualsSkillInput): string[] {
  return [...(skill ? [skill.pluginDir] : []), ...(bundle ? [bundle.pluginDir] : [])]
}

/** Grok takes Claude's plugin layout through `agent --plugin-dir`, once per folder, for this
 *  process only. */
export const loadGrokVisualsSkill: AcpVisualsSkillLoader = async (input) =>
  input.version !== null && isStableCliVersionFrom(input.version, GROK_PLUGIN_DIR_FIRST_VERSION)
    ? { pluginDirs: pluginDirsOf(input) }
    : null

/** `content` (the user's own inline config, if any) with `skillsRoots` added to its skill paths;
 *  null when that config is not one this can extend safely. */
export function withOpenCodeSkillsPath(
  content: string | undefined,
  skillsRoots: readonly string[]
): string | null {
  let config: unknown
  try {
    config = content?.trim() ? JSON.parse(content) : {}
  } catch {
    // JSONC or a typo: rewriting it would drop the user's settings.
    return null
  }
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    return null
  }
  const skills: unknown = 'skills' in config ? config.skills : undefined
  // 2.x also takes a bare list of paths and URLs.
  if (Array.isArray(skills)) {
    return JSON.stringify({ ...config, skills: [...skills, ...skillsRoots] })
  }
  if (skills === undefined) {
    return JSON.stringify({ ...config, skills: { paths: [...skillsRoots] } })
  }
  if (typeof skills !== 'object' || skills === null) {
    return null
  }
  const paths: unknown = 'paths' in skills ? skills.paths : []
  return Array.isArray(paths)
    ? JSON.stringify({ ...config, skills: { ...skills, paths: [...paths, ...skillsRoots] } })
    : null
}

// Why 2.x: 2.x adds inline `skills.paths` to the config files' list; 1.x lets it replace the
// user's own, so their skills would vanish from Quirky's chats.
const OPENCODE_MERGED_SKILL_PATHS_FIRST_VERSION = '2.0.14'

/** OpenCode reads `skills.paths` from the inline config variable. */
export const loadOpenCodeVisualsSkill: AcpVisualsSkillLoader = async ({
  skill,
  bundle,
  env,
  version
}) => {
  if (
    version === null ||
    !isStableCliVersionFrom(version, OPENCODE_MERGED_SKILL_PATHS_FIRST_VERSION)
  ) {
    return null
  }
  const content = withOpenCodeSkillsPath(env.OPENCODE_CONFIG_CONTENT, [
    ...(skill ? [skill.skillsRoot] : []),
    ...(bundle ? [bundle.skillRoot] : [])
  ])
  return content === null ? null : { env: { OPENCODE_CONFIG_CONTENT: content } }
}

// No gate: 17.0.5+ has `--plugin-dir`, but 18.1.5-18.1.8 skip its skills by default (no visuals).
/** OMP takes Claude's plugin layout through `--plugin-dir` too (repeatable), for this process only,
 *  beside the user's own plugins and skill folders. */
export const loadOmpVisualsSkill: AcpVisualsSkillLoader = async (input) => ({
  pluginDirs: pluginDirsOf(input)
})
