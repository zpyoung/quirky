import { z } from 'zod'
import { LocalModuleCliInstanceSchema } from './cli-transport'

const sha256 = z.string().regex(/^[a-f0-9]{64}$/)

export const LocalCliBuildOverlaySchema = z.strictObject({
  id: z.string().min(1).max(1024),
  digest: sha256
})
export type LocalCliBuildOverlay = z.infer<typeof LocalCliBuildOverlaySchema>

/** Describes one local CLI build; `targetInstance` is required so a build never falls back to a default host. */
export const LocalCliBuildManifestSchema = z.strictObject({
  buildId: sha256,
  installedVersion: z.string().min(1).max(128),
  protocols: z.array(z.int().positive()).min(1),
  overlays: z.array(LocalCliBuildOverlaySchema),
  targetInstance: LocalModuleCliInstanceSchema
})
export type LocalCliBuildManifest = z.infer<typeof LocalCliBuildManifestSchema>

/** What a desktop host reports about itself when a local CLI build opens a session. */
export const LocalCliHostInfoSchema = z.object({
  instance: LocalModuleCliInstanceSchema,
  protocol: z.int().positive(),
  version: z.string().optional(),
  // hosts that predate the field omit it and are treated as production
  isolated: z.boolean().optional()
})
export type LocalCliHostInfo = z.infer<typeof LocalCliHostInfoSchema>

/** Sent by the local CLI so the host can log and refuse builds it does not recognize. */
export const LocalCliHandshakeSchema = z.strictObject({
  buildId: sha256,
  protocol: z.int().positive(),
  instance: LocalModuleCliInstanceSchema
})
export type LocalCliHandshake = z.infer<typeof LocalCliHandshakeSchema>
