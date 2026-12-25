import { z } from 'zod'
import { indexView } from './index-view'

const { overlays: _overlays, ...view } = indexView

/** A `base` tree needs the commit it is the base of, and no other tree has one. */
export function namesItsBase({ tree, base }: { tree: string; base?: string }): boolean {
  return (tree === 'base') === (base !== undefined)
}

/** The view of an index without unsaved buffers, which a question can name instead of its ID. */
export const savedView = z.strictObject(view).refine(namesItsBase)
