import { C1_PAGE_CLOSURE } from './c1-page-closure'
import { C3_EXPLORER_CLOSURE_FAMILIES } from './c3-explorer-closure-families'
import { C3_PREVIEW_CLOSURE_FAMILIES } from './c3-preview-closure-families'
import type { PageClosurePins } from './page-closure'

/**
 * Goldens recorded inside the C3 (files) page closure, pinned by id; measured from the `.web.tsx`
 * entries. C1's families are inherited verbatim. Not exercised: a repeated save, and any files
 * subscription.
 */
export const C3_PAGE_CLOSURE: PageClosurePins = {
  ...C1_PAGE_CLOSURE,
  ...C3_EXPLORER_CLOSURE_FAMILIES,
  ...C3_PREVIEW_CLOSURE_FAMILIES
}
