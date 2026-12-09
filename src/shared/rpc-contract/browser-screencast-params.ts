import { z } from 'zod'

export const ScreencastReclaimForDesktop = z.object({
  browserPageId: z.string().min(1),
  subscriptionId: z.string().min(1)
})

export const ScreencastUnsubscribe = z.object({
  subscriptionId: z.string().min(1, 'Missing required --subscription-id')
})
