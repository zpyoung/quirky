import type React from 'react'
import { MessagesSquare } from 'lucide-react'
import { ClaudeIcon, DroidIcon, OpenAIIcon } from '@/components/status-bar/icons'
import type { TuiAgent } from '../../../shared/tui-agent'
import { isTuiAgent } from '../../../shared/tui-agent-config'
import type { TerminalAgent } from '../../../shared/terminal-agent'
import { formatAgentTypeLabel } from '../../../shared/agent-type-label'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { isPluginAgentId } from '../../../shared/plugins/plugin-agent-id'
import {
  AgentLetterIcon,
  AiderIcon,
  CopilotIcon,
  KiloIcon,
  OmpIcon,
  OpenCodeIcon,
  PiIcon
} from './agent-icon-glyphs'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { AGENT_FAVICON_ASSETS } from './agent-favicon-assets'
import { buildAgentCatalogEntries } from './agent-catalog-entries'
import { usePluginAgentDirectoryVersion } from './plugin-agent-directory'
import { PluginAgentIcon } from './plugin-agent-icon'

export type AgentCatalogEntry = {
  id: TuiAgent
  label: string
  /** Default CLI binary name used for PATH detection. */
  cmd: string
  searchAliases?: readonly string[]
  /** Direct or bundled image URL for agents whose project identity is not represented by a favicon service. */
  iconUrl?: string
  /** Domain for Google's favicon service — used for agents without an SVG icon. */
  faviconDomain?: string
  /** Homepage/install docs URL, sourced from the README agent badge list. */
  homepageUrl: string
}

// keyed container keeps the locale cache across hot swaps of this module
const agentCatalogs = new Map<'entries', () => AgentCatalogEntry[]>()

export function getAgentCatalog(): AgentCatalogEntry[] {
  let catalog = agentCatalogs.get('entries')
  if (!catalog) {
    catalog = createLocalizedCatalog(buildAgentCatalogEntries)
    agentCatalogs.set('entries', catalog)
  }
  return catalog()
}

export function getAgentLabel(agent: StructuredAgentId): string {
  return getAgentCatalog().find((entry) => entry.id === agent)?.label ?? formatAgentTypeLabel(agent)
}

export function AgentIcon({
  agent,
  size = 14
}: {
  agent: TerminalAgent | null | undefined
  size?: number
}): React.JSX.Element {
  // Why: render a neutral question-mark glyph when the agent identity is not
  // yet known. Before, the caller coerced null → 'claude', which caused Codex
  // panes to briefly show the Claude icon until the first hook callback
  // arrived.
  if (!agent) {
    return <AgentLetterIcon letter="?" size={size} />
  }
  if (agent === 'claude' || agent === 'claude-agent-teams') {
    return <ClaudeIcon size={size} />
  }
  if (agent === 'codex') {
    return <OpenAIIcon size={size} />
  }
  if (agent === 'droid') {
    return <DroidIcon size={size} />
  }
  if (agent === 'pi') {
    return <PiIcon size={size} />
  }
  if (agent === 'omp') {
    return <OmpIcon size={size} />
  }
  if (agent === 'aider') {
    return <AiderIcon size={size} />
  }
  if (agent === 'kilo') {
    return <KiloIcon size={size} />
  }
  if (agent === 'copilot') {
    return <CopilotIcon size={size} />
  }
  if (agent === 'opencode' || agent === 'opencode2') {
    return <OpenCodeIcon size={size} />
  }
  const catalogEntry = getAgentCatalog().find((a) => a.id === agent)
  // Why: prefer the favicon bundled at build time so the icon renders without a
  // live network request — Google's favicon service is unreachable in some
  // regions and offline, which left these icons broken (#8451).
  // Why: recognition-only DSB shares the bundled DeepSeek mark.
  const iconAgent = agent === 'dsb' ? 'dsh' : agent
  const bundledFaviconUrl = AGENT_FAVICON_ASSETS[iconAgent]
  // Why: one resolved src for guard + attribute so empty `iconUrl` cannot pass
  // a truthy `||` check while `??` still renders a broken `<img src="">`.
  const iconSrc = catalogEntry?.iconUrl ?? bundledFaviconUrl
  if (iconSrc) {
    return (
      <img
        src={iconSrc}
        width={size}
        height={size}
        alt=""
        aria-hidden
        style={{ borderRadius: 2 }}
      />
    )
  }
  if (catalogEntry?.faviconDomain) {
    // Why: agents without a published SVG icon or bundled favicon fall back to
    // their site favicon via Google's favicon service — same source the README
    // uses for the agent badge list.
    return (
      <img
        src={`https://www.google.com/s2/favicons?domain=${catalogEntry.faviconDomain}&sz=64`}
        width={size}
        height={size}
        alt=""
        aria-hidden
        style={{ borderRadius: 2 }}
      />
    )
  }
  return <AgentLetterIcon letter={getAgentLabel(agent).charAt(0).toUpperCase()} size={size} />
}

/**
 * A chat's icon: the shared Chat glyph with its engine's icon as a corner badge, so every chat
 * reads as Chat while the engine stays recognizable.
 */
export function ChatProviderIcon({
  engine,
  executionHostId,
  size = 14
}: {
  engine: string | null | undefined
  /** The chat's host, which decides how a plugin's engine is drawn. */
  executionHostId?: string
  size?: number
}): React.JSX.Element {
  const badgeSize = Math.max(8, Math.round(size * 0.65))
  // A plugin agent's name can arrive after the chat's tab is drawn.
  usePluginAgentDirectoryVersion()
  return (
    <span
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      data-chat-provider-icon={engine ?? 'unknown'}
      aria-hidden
    >
      <MessagesSquare width={size} height={size} />
      {engine ? (
        <span
          className="absolute -right-1 -bottom-1 inline-flex rounded-sm bg-background p-px"
          data-chat-engine-badge={engine}
        >
          {isPluginAgentId(engine) ? (
            <PluginAgentIcon agent={engine} executionHostId={executionHostId} size={badgeSize} />
          ) : isTuiAgent(engine) || engine === 'dsb' ? (
            <AgentIcon agent={engine} size={badgeSize} />
          ) : (
            <AgentLetterIcon
              letter={formatAgentTypeLabel(engine).charAt(0).toUpperCase()}
              size={badgeSize}
            />
          )}
        </span>
      ) : null}
    </span>
  )
}
