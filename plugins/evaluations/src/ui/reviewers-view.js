import { button, fileButton } from './datasets-view.js'
import { el, facts, table } from './element.js'

const STATES = ['planned', 'refused', 'approved', 'stopped', 'finished']
const PARTITION_OF = { search: 'development', shortlist: 'validation', qualification: 'holdout' }

export const partitionName = (t, purpose) => t(`partition.${PARTITION_OF[purpose]}`)

export function reviewersResults({ experiments }, { t, values, addSample, addPlan, open }) {
  return [
    el(
      'section',
      {},
      el('h2', {}, t('comparisons')),
      el('p', { class: 'muted' }, t('comparisonsNote')),
      el(
        'div',
        { class: 'actions' },
        button('add-sample', t('addSample'), () => addSample('reviewers')),
        button('add-behavior-sample', t('behavior.addSample'), () => addSample('behavior')),
        fileButton('add-plan', t('addPlan'), addPlan)
      ),
      el('p', { class: 'muted' }, t('sampleNote')),
      el('p', { class: 'muted' }, t('behavior.sampleNote')),
      experiments.length === 0
        ? el('p', { class: 'muted' }, t('noComparisons'))
        : table(
            t('comparisons'),
            ['comparison', 'status', 'partition', 'reviewers', 'reviewsDone', 'time'].map((key) =>
              t(key)
            ),
            experiments.map((item) => [
              button(`review:${item.reviewId}`, item.name, () => open(item.reviewId), 'link'),
              t(`comparison.${item.state}`),
              partitionName(t, item.purpose),
              item.armNames.join(' · '),
              `${item.done}/${item.planned}`,
              values.time(item.createdAt)
            ])
          )
    )
  ]
}

/** What someone who may not see plans or findings gets, such as a paired phone. */
export function reviewerCounts({ counts }, { t }) {
  return [
    el(
      'section',
      { 'aria-label': t('comparisons') },
      el('h2', {}, t('comparisons')),
      facts(STATES.map((state) => [t(`comparison.${state}`), String(counts[state] ?? 0)])),
      el('p', { class: 'muted' }, t('datasetsOnDesktop'))
    )
  ]
}
