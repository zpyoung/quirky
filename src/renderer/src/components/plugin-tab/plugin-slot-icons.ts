import { Check, Clock, History, Layers, ListChecks, Play, Settings, Shield } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { PluginSlot } from '../../../../shared/plugins/plugin-manifest'

export const pluginSlotIcons = {
  history: History,
  list: ListChecks,
  check: Check,
  settings: Settings,
  clock: Clock,
  play: Play,
  layers: Layers,
  shield: Shield
} satisfies Record<PluginSlot['icon'], LucideIcon>
