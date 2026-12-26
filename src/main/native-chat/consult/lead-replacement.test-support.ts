import type { LeadReplacement } from './lead-replacement'

/** A chat nothing else works for. */
export const NOTHING_WORKS: LeadReplacement = {
  isWorking: () => false,
  isClear: () => true,
  clear: async () => true,
  carryBudget: async () => undefined
}
