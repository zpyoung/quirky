import { z } from 'zod'

export const BrowserServerDownloadCopyRequest = z.object({
  environmentId: z.string().min(1),
  copyId: z.string().min(1).max(128),
  filename: z.string().min(1).max(2048),
  expectedEnvironmentPairingRevision: z.number().int().nonnegative().optional(),
  expectedEnvironmentRuntimeId: z.string().min(1)
})

export type BrowserServerDownloadCopyArgs = z.infer<typeof BrowserServerDownloadCopyRequest>
export type BrowserServerDownloadCopyResult =
  | { canceled: true }
  | { canceled: false; destinationPath: string }
