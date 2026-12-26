import { button, fileButton } from './datasets-view.js'
import { el, facts } from './element.js'
import { heading, muted, reasonList } from './experiment-view.js'

const textField = (id, text, attributes = {}) =>
  el(
    'div',
    {},
    el('label', { for: id }, text),
    el('input', { id, type: 'text', autocomplete: 'off', 'data-focus': id, ...attributes })
  )

export function selectionPage(data, refusal, context) {
  const { t, addRule, setEnabled, recommend } = context
  const taskClass = textField('selection-task-class', t('selection.taskClass'), {
    value: 'bug-fix'
  })
  const risk = textField('selection-risk', t('selection.risk'), { value: 'low' })
  const signals = textField('selection-signals', t('selection.signals'))
  const providers = textField('selection-providers', t('selection.providers'))
  const explicit = textField('selection-explicit', t('selection.explicit'))
  const ask = button('selection-recommend', t('selection.recommend'), () => {
    const parsedSignals = {}
    for (const part of signals.querySelector('input').value.split(',')) {
      const [key, value] = part.split('=').map((piece) => piece.trim())
      if (key && value) {
        parsedSignals[key] = value
      }
    }
    recommend({
      task: {
        projectKey: data.projectKey,
        taskClass: taskClass.querySelector('input').value.trim() || null,
        risk: risk.querySelector('input').value.trim() || null,
        signals: parsedSignals
      },
      providersDigest: providers.querySelector('input').value.trim() || null,
      explicitChoiceDigest: explicit.querySelector('input').value.trim() || null,
      withdrawnDigests: []
    })
  })
  const rec = data.lastRecommendation ?? data.recommendations?.[0] ?? null
  return [
    el(
      'div',
      { class: 'actions' },
      button('back', t('experiments.backToExperiments'), context.back)
    ),
    heading(t('selection.title')),
    muted(t('selection.note')),
    refusal?.length ? reasonList('selection.title', refusal, context) : null,
    el(
      'section',
      { 'aria-label': t('selection.rules') },
      el('h2', {}, t('selection.rules')),
      data.rules.length > 0
        ? data.rules.map((rule) =>
            el(
              'p',
              {},
              el('strong', {}, rule.name),
              ` — ${rule.cohort.taskClass} · ${rule.cohort.risk} · ${t('selection.targets', { count: rule.targetCount })}`
            )
          )
        : el('p', {}, t('selection.noRules')),
      fileButton('add-selection-rule', t('selection.addRule'), addRule)
    ),
    el(
      'section',
      { 'aria-label': t('selection.settings') },
      el('h2', {}, t('selection.settings')),
      facts([[t('selection.enabled'), data.isEnabled ? t('selection.on') : t('selection.off')]]),
      el(
        'div',
        { class: 'actions' },
        button(
          'selection-toggle',
          data.isEnabled ? t('selection.disable') : t('selection.enable'),
          () => setEnabled(!data.isEnabled)
        )
      )
    ),
    el(
      'section',
      { 'aria-label': t('selection.recommend') },
      el('h2', {}, t('selection.recommend')),
      muted(t('selection.recommendNote')),
      taskClass,
      risk,
      signals,
      providers,
      explicit,
      el('div', { class: 'actions' }, ask)
    ),
    rec
      ? el(
          'section',
          { 'aria-label': t('selection.recommendation') },
          el('h2', {}, t('selection.recommendation')),
          facts([
            [t('selection.kind'), t(`selection.kind.${rec.kind}`)],
            [t('selection.candidate'), rec.configurationDigest ?? t('none')],
            [t('selection.rollback'), rec.rollbackDigest],
            [t('selection.model'), rec.model ?? t('none')]
          ]),
          rec.reasons?.length ? reasonList('selection.title', rec.reasons, context) : null
        )
      : null
  ].filter(Boolean)
}

export function selectionCount({ counts }, { t, back }) {
  return [
    el('div', { class: 'actions' }, button('back', t('experiments.backToExperiments'), back)),
    heading(t('selection.title')),
    el('p', {}, t('selection.counts', { count: counts?.rules ?? 0 }))
  ]
}
