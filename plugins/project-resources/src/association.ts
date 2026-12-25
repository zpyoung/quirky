import { z } from 'zod'
import { OWNING_HOST } from './resource-entry'

export const SUBJECT_NAMESPACE = 'quirky.project-resources'
/** Projects, folders and worktrees belong to the host itself. */
export const HOST_NAMESPACE = 'quirky'
export const WORKSTREAMS = 'quirky.workstreams'

export const subjectReferenceSchema = z.strictObject({
  kind: z.enum(['resource', 'collection']),
  id: z.string().min(1).max(100)
})
export type SubjectReference = z.infer<typeof subjectReferenceSchema>

export const targetKindSchema = z.enum(['project', 'folder', 'worktree', 'workstream'])
export type TargetKind = z.infer<typeof targetKindSchema>
/** What a link points at. The plugin or host in `namespace` decides whether it still exists. */
export type AssociationTarget = {
  hostId: string
  namespace: string
  kind: TargetKind
  id: string
  /** What it was called when it was linked, for when its owner can't be asked. */
  name: string
}

/** One purpose for one resource or collection. Another project needs its own record. */
export const associationSchema = z.strictObject({
  version: z.literal(1),
  id: z.string().regex(/^lnk_[0-9a-f-]{36}$/),
  subject: subjectReferenceSchema.extend({
    hostId: z.literal(OWNING_HOST),
    namespace: z.literal(SUBJECT_NAMESPACE),
    projectKey: z.string().min(1)
  }),
  target: z.strictObject({
    hostId: z.string().min(1),
    namespace: z.string().min(1),
    projectKey: z.string().min(1),
    kind: targetKindSchema,
    /** Left out for a caller that must not learn the path in it. */
    id: z.string().min(1).optional(),
    name: z.string().min(1)
  }),
  purpose: z.string().min(1),
  note: z.string().min(1).nullable(),
  revision: z.int().positive(),
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative()
})
export type Association = z.infer<typeof associationSchema>

/** A link as a row or a removal question shows it. */
export const linkedPlaceSchema = z.strictObject({
  id: z.string().min(1),
  subject: subjectReferenceSchema,
  kind: targetKindSchema,
  name: z.string().min(1)
})
export type LinkedPlace = z.infer<typeof linkedPlaceSchema>

/** A link of a collection, for one resource in it. */
export const inheritedPlaceSchema = z.strictObject({
  id: z.string().min(1),
  resourceId: z.string().min(1),
  kind: targetKindSchema,
  name: z.string().min(1)
})
export type InheritedPlace = z.infer<typeof inheritedPlaceSchema>
