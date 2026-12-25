import { datasetsPanel } from './datasets-panel.js'
import { experimentsPanel } from './experiments-panel.js'
import { improvementsPanel } from './improvements-panel.js'
import { outcomesPanel } from './outcomes-panel.js'
import { reviewersPanel } from './reviewers-panel.js'
import experimentTexts from './translations-experiments.json'
import frontierTexts from './translations-frontier.json'
import outcomeTexts from './translations-outcomes.json'
import reasonTexts from './translations-reasons.json'
import improvementTexts from './translations-improvements.json'
import searchTexts from './translations-searches.json'
import verificationTexts from './translations-verification.json'

/** Texts that more than one section shows. */
export const SHARED_TEXTS = [reasonTexts, frontierTexts]

/**
 * The tabs after Runs, in their order. `panel(parts)` returns `show(focus)`, `reset(opened)` and,
 * if Refresh reads something new, `refresh()`. It draws only after its own work, never on a timer.
 */
export const SECTIONS = [
  {
    id: 'outcomes',
    nameKey: 'outcomes.tab',
    // Place for the texts of loops, which open inside this tab.
    texts: [outcomeTexts, verificationTexts],
    panel: outcomesPanel
  },
  { id: 'datasets', nameKey: 'datasets', panel: datasetsPanel, texts: [] },
  { id: 'reviewers', nameKey: 'reviewers', panel: reviewersPanel, texts: [] },
  {
    id: 'experiments',
    nameKey: 'experiments.tab',
    texts: [experimentTexts, searchTexts],
    panel: experimentsPanel
  },
  {
    id: 'improvements',
    nameKey: 'improvements.tab',
    texts: [improvementTexts],
    panel: improvementsPanel
  }
]
