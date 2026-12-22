import type React from 'react'
import { AgentLetterIcon } from './agent-icon-glyphs'
import { pluginAgentPresentation, usePluginAgentDirectoryVersion } from './plugin-agent-directory'

/** A plugin agent's own icon, or its initial. The plugin's image is only ever an image source. */
export function PluginAgentIcon({
  agent,
  executionHostId,
  size = 14
}: {
  agent: string
  /** The host whose chat or launch the icon stands for. */
  executionHostId?: string
  size?: number
}): React.JSX.Element {
  usePluginAgentDirectoryVersion()
  const { name, iconUrl } = pluginAgentPresentation(agent, executionHostId)
  if (iconUrl) {
    return (
      <img
        src={iconUrl}
        width={size}
        height={size}
        alt=""
        aria-hidden
        style={{ borderRadius: 2 }}
      />
    )
  }
  return <AgentLetterIcon letter={name.charAt(0).toUpperCase()} size={size} />
}
