import { z } from 'zod'
import { CHROME_EXTENSION_ID_PATTERN } from '../browser-extensions'

const profileId = z.string().min(1).max(100).optional()

export const ExtensionList = z.object({ profileId }).default({})
export const ExtensionReload = z.object({
  extensionId: z.string().regex(CHROME_EXTENSION_ID_PATTERN),
  profileId
})
