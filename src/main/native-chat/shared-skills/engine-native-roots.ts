import { isAbsolute, join, relative, sep } from 'node:path'
import type {
  NativeChatSkillEngine,
  SharedSkillEngineHomes
} from '../../../shared/native-chat-shared-skills'

/**
 * The skill folders an engine loads on its own, so Quirky never hands it a copy. Enabled Claude
 * and Codex plugins are also native to their engine, but they live wherever the plugin installed,
 * so the inventory records them per skill instead of listing them here. Workspace folders are
 * left out when the chat has no workspace.
 */
export function engineNativeRoots(
  engine: NativeChatSkillEngine,
  homeDir: string,
  homes: SharedSkillEngineHomes,
  workspacePath: string | null
): string[] {
  const agentsHome = join(homeDir, '.agents', 'skills')
  const inWorkspace = (...segments: string[]): string[] =>
    workspacePath ? [join(workspacePath, ...segments)] : []
  switch (engine) {
    case 'claude':
      return [join(homes.claude, 'skills'), ...inWorkspace('.claude', 'skills')]
    case 'codex':
      return [agentsHome, ...inWorkspace('.agents', 'skills'), join(homes.codex, 'skills')]
    case 'pi':
      return [
        join(homes.pi, 'skills'),
        agentsHome,
        ...inWorkspace('.pi', 'skills'),
        ...inWorkspace('.agents', 'skills')
      ]
    case 'opencode':
    case 'opencode2':
      return [
        join(homeDir, '.config', 'opencode', 'skills'),
        join(homeDir, '.claude', 'skills'),
        agentsHome,
        ...inWorkspace('.opencode', 'skills'),
        ...inWorkspace('.claude', 'skills'),
        ...inWorkspace('.agents', 'skills')
      ]
    case 'grok':
      return [join(homes.grok, 'skills')]
    case 'omp':
      return [join(homeDir, '.omp', 'agent', 'skills')]
    case 'antigravity':
      return [join(homeDir, '.gemini', 'config', 'skills')]
    case 'acp-other':
      return []
  }
}

/** Whether `path` is `root` or sits inside it, by path text alone. */
export function isPathWithin(path: string, root: string): boolean {
  const relation = relative(root, path)
  return (
    relation === '' ||
    (relation !== '..' && !relation.startsWith(`..${sep}`) && !isAbsolute(relation))
  )
}
