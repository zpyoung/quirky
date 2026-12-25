// When the model should show a card, in the words it reads. Quirky enforces two of these itself: no
// card at all where the person wants text, and no second one for a request in automatic mode.

import type { HarnessModuleBridge, HarnessModuleSettings } from '@quirky/plugin-sdk/harness-bridge'

type CardMode = HarnessModuleSettings['present']['cards']

/** A Quirky from before the choice says nothing, which means what it means everywhere else. */
export const cardMode = (bridge: HarnessModuleBridge<'present'>): CardMode =>
  bridge.settings()?.cards ?? 'on-request'

const CARD_EXAMPLES = [
  'report.v1: a table of packages and sizes, not one number',
  'decision.v1: two caches to weigh, not a yes or no question',
  'review.v1: findings to pick from, not one nit',
  'behavior-review.v1: what users will see change, not a rename',
  'plan.v1: steps to cut or reorder, not a one-file fix',
  'benchmark.v1: repeated runs before and after, not one timing',
  'progress.v1: checks that run for minutes, not a quick command'
]

const WHEN_A_CARD_FITS = `A card fits:\n${CARD_EXAMPLES.map((example) => `- ${example}`).join('\n')}\nA short fact, a status ping, one error and a permission prompt stay in text.`

const BY_MODE: Record<Exclude<CardMode, 'text'>, string> = {
  'on-request':
    'Call it only when the user asks for a card, a report, a table or a list to choose from. Answer everything else in ordinary text.',
  automatic:
    'You may call it without being asked, but only where a card fits. A request gets one card at most: to update it, call again with the same title.'
}

/** They are part of the tool, which every request carries from the first one on. */
export const cardRules = (mode: CardMode): string =>
  [
    WHEN_A_CARD_FITS,
    mode === 'automatic' ? BY_MODE.automatic : BY_MODE['on-request'],
    'When the user wants plain text or prose, or cards are hard for them to use, answer in text and don’t call it.'
  ].join('\n')
