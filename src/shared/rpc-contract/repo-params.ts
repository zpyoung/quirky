import { z } from 'zod'
import { OptionalExecutionHostId } from './worktree-params'
import { OptionalFiniteNumber, OptionalString, requiredString } from './rpc-param-primitives'
import { createRepoUpdateSchema } from './repo-update-params'
import { RepoShow } from './github-repo-target-params'

export const RepoPath = z.object({
  path: requiredString('Missing repo path'),
  kind: z.enum(['git', 'folder']).optional(),
  displayName: OptionalString
})

export const RepoCreate = z.object({
  parentPath: requiredString('Missing parent path'),
  name: requiredString('Missing repo name'),
  kind: z.enum(['git', 'folder']).optional()
})

export const RepoClone = z.object({
  url: requiredString('Missing clone URL'),
  destination: requiredString('Missing clone destination')
})

export const RepoCloneCancel = z.object({ operationId: z.uuid() })
export const RepoCloneCancellable = RepoClone.merge(RepoCloneCancel)

export const RepoSetBaseRef = z.object({
  repo: requiredString('Missing repo selector'),
  ref: requiredString('Missing base ref')
})

export const RepoUpdate = createRepoUpdateSchema(RepoShow.shape)

export const RepoSearchRefs = RepoShow.extend({
  query: z
    .unknown()
    .transform((v) => (typeof v === 'string' ? v : undefined))
    .pipe(z.string({ message: 'Missing query' })),
  limit: OptionalFiniteNumber
})

export const RepoReorder = z.object({
  orderedIds: z.array(z.string())
})

export const ProjectGroupCreate = z.object({
  name: requiredString('Missing group name'),
  parentPath: OptionalString,
  connectionId: OptionalString.nullable().optional(),
  parentGroupId: OptionalString.nullable().optional(),
  createdFrom: z.enum(['manual', 'folder-scan', 'migration']).optional()
})

export const ProjectGroupFolderScriptsSchema = z.object({
  setup: z.string().max(65_536),
  archive: z.string().max(65_536)
})

export const ProjectGroupUpdate = z.object({
  groupId: requiredString('Missing group id'),
  updates: z.object({
    name: OptionalString,
    isCollapsed: z.boolean().optional(),
    tabOrder: OptionalFiniteNumber,
    rootProjectOrder: z.number().finite().nullable().optional(),
    color: OptionalString.nullable().optional(),
    folderScripts: ProjectGroupFolderScriptsSchema.nullable().optional(),
    addTags: z.array(z.string()).optional(),
    removeTags: z.array(z.string()).optional()
  })
})

export const ProjectGroupSelector = z.object({
  groupId: requiredString('Missing group id')
})

// Why `connectionId` is optional: older clients omit it, and older hosts strip it (bare selector).
export const ProjectGroupMoveProject = z.object({
  repo: requiredString('Missing repo selector'),
  groupId: OptionalString.nullable(),
  order: OptionalFiniteNumber,
  connectionId: z.string().nullable().optional(),
  repoHostId: OptionalExecutionHostId
})

export const ProjectGroupScanNested = z.object({
  path: requiredString('Missing folder path')
})

// Why optional: older clients omit them and older hosts strip them.
const NestedImportShared = {
  parentPath: requiredString('Missing parent path'),
  projectPaths: z.array(z.string()),
  scanId: OptionalString,
  connectionId: OptionalString
}

export const ProjectGroupImportNested = z.discriminatedUnion('mode', [
  z.object({
    ...NestedImportShared,
    groupName: z.string().optional().default(''),
    mode: z.literal('group')
  }),
  z.object({
    ...NestedImportShared,
    // Why: blank group names fall back to the scanned folder basename; separate
    // imports do not create a group but share the same renderer payload shape.
    groupName: z.string().optional().default(''),
    mode: z.literal('separate')
  })
])

export const RepoIssueCommandWrite = RepoShow.extend({
  content: z.string()
})

export const RepoSparsePresetSave = RepoShow.extend({
  id: OptionalString,
  name: requiredString('Missing preset name'),
  directories: z.array(z.string())
})

export const RepoSparsePresetRemove = RepoShow.extend({
  presetId: requiredString('Missing preset id')
})
