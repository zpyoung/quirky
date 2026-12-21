import type { AgentType } from './agent-status-types'
import { isPluginAgentId } from './plugins/plugin-agent-id'

// Shared so the desktop renderer and the mobile app show the same agent name
// (e.g. native chat's empty state on both surfaces) from one source of truth.
const WELL_KNOWN_LABELS: Record<string, string> = {
  claude: 'Claude',
  codebuddy: 'CodeBuddy',
  openclaude: 'OpenClaude',
  codex: 'Codex',
  qoder: 'Qoder CLI',
  qodercli: 'Qoder CLI',
  gemini: 'Gemini',
  antigravity: 'Antigravity',
  amp: 'Amp',
  copilot: 'GitHub Copilot',
  opencode: 'OpenCode',
  opencode2: 'OpenCode 2',
  'mimo-code': 'MiMo Code',
  cursor: 'Cursor',
  aider: 'Aider',
  pi: 'Pi',
  omp: 'OMP',
  'prime-agent': 'Prime Agent',
  droid: 'Droid',
  'command-code': 'Command Code',
  grok: 'Grok',
  hermes: 'Hermes',
  devin: 'Devin',
  ante: 'Ante',
  trae: 'Trae',
  kimi: 'Kimi',
  muse: 'Muse',
  zcode: 'ZCode',
  dsh: 'DeepSeek Harness',
  dsb: 'DeepSeek Build',
  jcode: 'Jcode'
}

let pluginAgentName: ((agent: string) => string) | undefined

/** How a client that has read its hosts' agent lists names a plugin's agent; unset, the id shows. */
export function setPluginAgentNameResolver(resolver: (agent: string) => string): void {
  pluginAgentName = resolver
}

export function formatAgentTypeLabel(agentType: AgentType | null | undefined): string {
  if (!agentType || agentType === 'unknown') {
    return 'Agent'
  }
  if (pluginAgentName && isPluginAgentId(agentType)) {
    return pluginAgentName(agentType)
  }
  // Capitalize well-known names nicely; pass through custom names as-is
  return WELL_KNOWN_LABELS[agentType] ?? agentType
}
