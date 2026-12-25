import { datasetsPanel } from './datasets-panel.js'
import { experimentsPanel } from './experiments-panel.js'
import { outcomesPanel } from './outcomes-panel.js'
import { reviewersPanel } from './reviewers-panel.js'
import experimentTexts from './translations-experiments.json'
import frontierTexts from './translations-frontier.json'
import reasonTexts from './translations-reasons.json'
import outcomeTexts from './translations-outcomes.json'
import verificationTexts from './translations-verification.json'
import workTexts from './translations-work.json'
import { workPanel } from './work-panel.js'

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
    panel: outcomesPanel,
    texts: [outcomeTexts, verificationTexts]
  },
  { id: 'work', nameKey: 'work.tab', panel: workPanel, texts: [workTexts] },
  { id: 'datasets', nameKey: 'datasets', panel: datasetsPanel, texts: [] },
  { id: 'reviewers', nameKey: 'reviewers', panel: reviewersPanel, texts: [] },
  {
    id: 'experiments',
    nameKey: 'experiments.tab',
    panel: experimentsPanel,
    texts: [experimentTexts]
  }
]
