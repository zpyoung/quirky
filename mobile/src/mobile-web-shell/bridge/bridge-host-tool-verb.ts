import { z } from 'zod'

const placeName = z.string().min(1).max(256)

/** A plugin panel and what it opens with. The panel's host checks every name of it again. */
export const hostToolPanelSchema = z.strictObject({
  pluginKey: placeName,
  panelId: placeName,
  slotId: placeName,
  projectKey: z.string().min(1).max(4096),
  resourceId: placeName
})
export type MobileHostToolPanel = z.infer<typeof hostToolPanelSchema>

export const hostToolOpenParamsSchema = z.discriminatedUnion('tool', [
  z.strictObject({ tool: z.literal('mcp') }),
  z.strictObject({ tool: z.literal('plugins'), panel: hostToolPanelSchema.optional() })
])
export type MobileHostToolOpen = z.infer<typeof hostToolOpenParamsSchema>
export type MobileHostTool = MobileHostToolOpen['tool']
export const hostToolOpenResultSchema = z.strictObject({ opened: z.literal(true) })
