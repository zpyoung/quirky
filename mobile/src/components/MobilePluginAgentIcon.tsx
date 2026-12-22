import { useState } from 'react'
import { Image } from 'react-native'
import { Bot } from 'lucide-react-native'
import { useMobilePluginAgentIcon } from '../session/use-mobile-plugin-agent'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

/** A plugin agent's own icon, drawn only as an image source, else the generic agent icon. */
export function MobilePluginAgentIcon({ agentId, size }: { agentId: string; size: number }) {
  useMobileColorScheme()
  const icon = useMobilePluginAgentIcon(agentId)
  const [failed, setFailed] = useState<string | null>(null)
  if (!icon || icon === failed) {
    return <Bot size={size} color={colors.textSecondary} strokeWidth={2.1} />
  }
  return (
    <Image
      source={{ uri: icon }}
      style={{ width: size, height: size, borderRadius: 2 }}
      onError={() => setFailed(icon)}
    />
  )
}
