import { z } from 'zod'

export const panelSessionTokenSchema = z.string().min(32).max(128)
export const mobilePluginActions = ['service.fetch', 'commands.invoke'] as const
