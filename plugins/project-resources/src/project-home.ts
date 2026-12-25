import { z } from 'zod'
import type { ResourceEntry } from './resource-entry'

/** The parts of a home that hold pins, in the order they are shown. */
export const shelfSchema = z.enum(['pins', 'documentation', 'dashboards', 'snippets'])
export type Shelf = z.infer<typeof shelfSchema>

/** The parts that other owners answer for. The home asks for each one by itself. */
export const homeSectionSchema = z.enum(['workstreams', 'sessions', 'decisions', 'runs'])
export type HomeSection = z.infer<typeof homeSectionSchema>

/** What the last person here left for the next one. Nothing but their edit ever changes it. */
export const homeNoteSchema = z.strictObject({
  lastOutcome: z.string().min(1).nullable(),
  nextStep: z.string().min(1).nullable(),
  revision: z.int().positive(),
  editedAt: z.int().nonnegative().nullable()
})
export type HomeNote = z.infer<typeof homeNoteSchema>

export const homeLayoutSchema = z.strictObject({
  compact: z.boolean(),
  /** A collapsed part isn't asked for until someone opens it. */
  collapsed: z
    .array(z.union([shelfSchema, homeSectionSchema]))
    .max(shelfSchema.options.length + homeSectionSchema.options.length),
  /** Only there when someone turned it off. Pins then change on a refresh, not by themselves. */
  updates: z.literal('off').optional()
})
export type HomeLayout = z.infer<typeof homeLayoutSchema>
export const DEFAULT_LAYOUT: HomeLayout = { compact: false, collapsed: [] }

/** Covers which resources are pinned, their order and their shelves. */
export type PinOrder = { revision: number }
export type Pin = { entry: ResourceEntry; shelf: Shelf }

const DOCUMENTS = /\.(?:adoc|docx?|html?|md|mdx|pdf|rst|txt)$/i

/** Where a pin goes until the user puts it somewhere else. */
export function usualShelf({ source }: ResourceEntry): Shelf {
  switch (source.kind) {
    case 'snippet':
      return 'snippets'
    case 'live':
      return 'dashboards'
    case 'record':
      return source.recordType === 'view' ? 'dashboards' : 'pins'
    case 'project-path':
    case 'workspace-path':
    case 'external-item':
      return source.item !== 'folder' && DOCUMENTS.test(source.name) ? 'documentation' : 'pins'
    default:
      return 'pins'
  }
}
