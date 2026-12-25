import { readResourceAddress, type ResourceAddress } from '@quirky/plugin-sdk/live-resources'
import { z } from 'zod'
import { TRACKER_PROVIDERS } from './tracker-item'

export const ENTRY_VERSION = 1

/** The owning host's own name. Records stay on the host that holds the project. */
export const OWNING_HOST = 'local'

/** Another plugin's live resource. The address grants nothing and is stored unchanged. */
export const liveAddressSchema = z.custom<ResourceAddress>((value) => readResourceAddress(value).ok)

const sourceFields = { identity: z.string().min(1), name: z.string().min(1) }

/** What was referenced. Only a new save writes these fields, never a user's edit. */
export const resourceSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('link'), ...sourceFields, url: z.url() }),
  z.strictObject({
    kind: z.literal('tracker'),
    ...sourceFields,
    url: z.url(),
    provider: z.enum(TRACKER_PROVIDERS),
    itemType: z.enum(['issue', 'pr', 'mr'])
  }),
  z.strictObject({ kind: z.literal('live'), ...sourceFields, address: liveAddressSchema }),
  z.strictObject({ kind: z.literal('project-path'), ...sourceFields, path: z.string().min(1) }),
  z.strictObject({
    kind: z.literal('workspace-path'),
    ...sourceFields,
    path: z.string().min(1),
    /** Desktop callers only, because a worktree key holds its absolute path. */
    workspaceKey: z.string().min(1).optional()
  })
])
export type ResourceSource = z.infer<typeof resourceSourceSchema>

/** What the user wrote about the resource. */
export const userMetadataSchema = z.strictObject({ label: z.string().min(1).nullable() })

export const provenanceSchema = z.strictObject({ savedFrom: z.literal('desktop') })

export const resourceEntrySchema = z.strictObject({
  version: z.literal(ENTRY_VERSION),
  /** The catalog's own ID. It is never a provider's ID or a live resource address. */
  id: z.string().regex(/^res_[0-9a-f-]{36}$/),
  scope: z.strictObject({
    hostId: z.literal(OWNING_HOST),
    projectKey: z.string().regex(/^(project|folder):/)
  }),
  source: resourceSourceSchema,
  user: userMetadataSchema,
  revision: z.int().positive(),
  provenance: provenanceSchema,
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative()
})
export type ResourceEntry = z.infer<typeof resourceEntrySchema>
