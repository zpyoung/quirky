import { z } from 'zod'

const identity = z.string().min(1).max(4096)
export const projectScope = z
  .string()
  .regex(/^(project|folder):[^\0\r\n]+$/)
  .max(4096)
export const projectGrants = z.array(projectScope).min(1).max(256)
const member = { id: identity, projectGroupId: identity.nullable() }
export const projectCatalog = z.strictObject({
  approved: projectGrants,
  projects: z.array(
    z.strictObject({ id: identity, displayName: identity, sourceRepoIds: z.array(identity) })
  ),
  repos: z.array(z.strictObject(member)),
  folders: z.array(z.strictObject({ ...member, name: identity })),
  groups: z.array(
    z.strictObject({ id: identity, name: identity, parentGroupId: identity.nullable() })
  ),
  worktrees: z.array(
    z.strictObject({
      id: identity,
      repoId: identity,
      projectId: identity.nullable(),
      /** The worktree's verified branch. Only for plugins that answer `agentManifest` for the host. */
      branch: identity.nullable().optional()
    })
  ),
  detached: z.array(projectScope),
  /** How often the owner took each project back. Only for plugins that require sessions.reviewedStart. */
  withdrawals: z.record(projectScope, z.int().nonnegative()).optional()
})

export type PluginProjectCatalog = z.infer<typeof projectCatalog>
