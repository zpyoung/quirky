import { z } from 'zod'

export const collectionSchema = z.strictObject({
  id: z.string().regex(/^col_[0-9a-f-]{36}$/),
  name: z.string().min(1),
  /** How many resources it holds. */
  size: z.int().nonnegative(),
  /** Goes up when its name, members or order change. */
  revision: z.int().positive(),
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative()
})
export type Collection = z.infer<typeof collectionSchema>

/** What one collection says about a resource. No other collection shows it. */
export const membershipSchema = z.strictObject({
  id: z.string().regex(/^mem_[0-9a-f-]{36}$/),
  collectionId: z.string().min(1),
  resourceId: z.string().min(1),
  purpose: z.string().min(1),
  label: z.string().min(1).nullable(),
  note: z.string().min(1).nullable(),
  /** Goes up when the text changes. Moving a member changes the collection's revision instead. */
  revision: z.int().positive(),
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative()
})
export type Membership = z.infer<typeof membershipSchema>

/** Where a resource is used, within its own project or folder. */
export const placementSchema = z.strictObject({
  membershipId: z.string().min(1),
  resourceId: z.string().min(1),
  collectionId: z.string().min(1),
  collectionName: z.string().min(1)
})
export type Placement = z.infer<typeof placementSchema>
