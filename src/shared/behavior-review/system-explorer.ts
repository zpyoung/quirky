import { z } from 'zod'
import { projectScope } from '../plugins/project-catalog'

/** The plugin that compares versions, and the panel of it that shows the paths they changed. */
export const SYSTEM_EXPLORER = {
  pluginKey: 'quirky.code-intelligence',
  panelId: 'explorer',
  slotId: 'explorer-workspace'
} as const

/** What the panel opens with. It names nothing of the source, and the panel checks each grant again. */
export const SystemExplorerPlaceSchema = z.object({
  projectKey: projectScope,
  resourceId: z.string().regex(/^context:[a-f0-9]{32}$/)
})

export type SystemExplorerPlace = z.infer<typeof SystemExplorerPlaceSchema>
