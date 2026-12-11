import { z } from 'zod'

export const ScreencastReclaimForDesktop = z.object({
  browserPageId: z.string().min(1),
  subscriptionId: z.string().min(1)
})

export const ScreencastUnsubscribe = z.object({
  subscriptionId: z.string().min(1, 'Missing required --subscription-id')
})

export const ScreencastAck = z.object({
  subscriptionId: z.string().min(1),
  seq: z.number().int().min(0).max(0xffffffff)
})

// A `pagePrompt` event's requestId; `answer` is checked by the prompt's own kind, and null declines it.
export const PagePromptAnswer = z.object({
  requestId: z.string().min(1),
  subscriptionId: z.string().min(1).optional(),
  answer: z.unknown()
})

export const ReleasePrintPdf = z.object({ printId: z.string().min(1) })

export const ReadPrintPdf = ReleasePrintPdf.extend({
  offset: z.number().int().nonnegative().optional()
})

export const BrowserDownloadCopyToken = z.object({ copyId: z.string().min(1).max(128) })
