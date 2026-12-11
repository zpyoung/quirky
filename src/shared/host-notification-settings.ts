import { z } from 'zod'

export const HostNotificationSettingsSchema = z.object({
  enabled: z.boolean(),
  agentNeedsInput: z.boolean()
})

export type HostNotificationSettings = z.output<typeof HostNotificationSettingsSchema>

export function resolveHostNotificationSettings(
  saved: Partial<HostNotificationSettings> | undefined
): HostNotificationSettings {
  return {
    enabled: saved?.enabled !== false,
    agentNeedsInput: saved?.agentNeedsInput !== false
  }
}
