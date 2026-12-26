// When an agent may show a card in its chat. One choice per extension, kept with its approval.

import { z } from 'zod'

export const CARD_MODES = ['text', 'on-request', 'automatic'] as const
export type CardMode = (typeof CARD_MODES)[number]

export const cardModeSchema = z.enum(CARD_MODES)

/** Also what an approval from before the choice existed means. */
export const DEFAULT_CARD_MODE: CardMode = 'on-request'

/** What the host tells an extension about its modules, beside which of them are on. */
export type HarnessModuleSettings = {
  present: { cards: CardMode }
  /** Whether this host licensed a manifest provider for pinned-context. Absent on older hosts. */
  'pinned-context'?: { manifest: boolean }
}
