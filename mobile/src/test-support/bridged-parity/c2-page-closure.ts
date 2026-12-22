import { C1_PAGE_CLOSURE } from './c1-page-closure'
import { C2_TASK_SOURCE_CLOSURE_FAMILIES } from './c2-task-source-closure-families'
import { C2_WORK_ITEM_CLOSURE_FAMILIES } from './c2-work-item-closure-families'
import type { PageClosurePins } from './page-closure'

/**
 * Goldens recorded inside the C2 (tasks screen) page closure, pinned by id; measured from the
 * `.web.tsx` entry. C1's families are inherited verbatim, not re-derived, because C2's
 * classification rule disagrees with some of them. A family with no byte-identical golden only has
 * its divergence's name pinned.
 */
export const C2_PAGE_CLOSURE: PageClosurePins = {
  ...C1_PAGE_CLOSURE,
  ...C2_WORK_ITEM_CLOSURE_FAMILIES,
  ...C2_TASK_SOURCE_CLOSURE_FAMILIES
}
