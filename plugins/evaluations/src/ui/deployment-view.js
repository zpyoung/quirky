import { button, fileButton } from './datasets-view.js'
import { el, facts, table } from './element.js'
import { amountText, muted } from './experiment-view.js'
import { field } from './findings-view.js'

const phaseText = (context, phase) => context.t(`deployments.phase.${phase}`)

const selectionText = (context, isCandidateSelected) =>
  context.t(isCandidateSelected ? 'deployments.selectionCandidate' : 'deployments.selectionPrior')

export function deploymentList(data, context) {
  const { t, back, open, addPlan } = context
  return [
    el(
      'section',
      {},
      el('h1', { tabindex: -1, 'data-focus': 'heading' }, t('deployments')),
      muted(t('deployments.note')),
      el(
        'div',
        { class: 'actions' },
        button('back', t('experiments.backToExperiments'), back),
        fileButton('add-deployment', t('deployments.new'), addPlan)
      ),
      data.deployments.length === 0
        ? el('p', {}, t('deployments.none'))
        : table(
            t('deployments'),
            [
              t('deployments.name'),
              t('deployments.phase'),
              t('deployments.selection'),
              t('deployments.qualified')
            ],
            data.deployments.map((deployment) =>
              deployment.isDamaged
                ? [deployment.deploymentId, t('deployments.damaged'), '', '']
                : [
                    button(
                      `deployment:${deployment.deploymentId}`,
                      deployment.name,
                      () => open(deployment.deploymentId),
                      'link'
                    ),
                    phaseText(context, deployment.phase),
                    selectionText(context, deployment.isCandidateSelected),
                    deployment.isQualified ? t('yes') : t('no')
                  ]
            )
          ),
      muted(t('deployments.count', { count: String(data.count) }))
    )
  ]
}

export function deploymentCount({ count }, context) {
  const { t, back } = context
  return [
    el(
      'section',
      {},
      el('h1', { tabindex: -1, 'data-focus': 'heading' }, t('deployments')),
      facts([[t('deployments'), String(count)]]),
      el('div', { class: 'actions' }, button('back', t('experiments.backToExperiments'), back)),
      muted(t('deployments.onDesktop'))
    )
  ]
}

export function deploymentDetail(data, context) {
  const {
    t,
    values,
    reasonText,
    back,
    qualify,
    approveLive,
    rollback,
    stop,
    assign,
    recordOutcome,
    turnPage
  } = context
  const { phase, blockers, assignments, assignmentCount, events, verdicts } = data
  const unitField = field('deployment-unit', t('deployments.unitId'))
  const outcomeField = field('deployment-outcome', t('deployments.outcome'))
  const costField = field('deployment-cost', t('deployments.cost'), { inputmode: 'decimal' })
  const read = (root, id) => root.querySelector(`#${id}`).value.trim()
  const mayAssign = phase === 'shadow' || phase === 'trial'
  return [
    el(
      'section',
      {},
      el('h1', { tabindex: -1, 'data-focus': 'heading' }, data.name),
      muted(t('deployments.note')),
      facts([
        [t('deployments.phase'), phaseText(context, phase)],
        [t('deployments.selection'), selectionText(context, data.isCandidateSelected)],
        [
          t('deployments.spent'),
          data.spentKnownMicros === 0 && data.unknownOutcomes > 0
            ? t('unavailable')
            : amountText(context, 'usd-micros', data.spentKnownMicros)
        ],
        [t('deployments.unknownOutcomes'), String(data.unknownOutcomes)],
        [
          t('deployments.qualified'),
          data.qualified
            ? `${data.qualified.verdictId} · ${values.time(data.qualified.at)}`
            : t('no')
        ]
      ]),
      blockers.length > 0
        ? el(
            'div',
            {},
            el('h2', {}, t('deployments.blocked')),
            el(
              'ul',
              {},
              blockers.map(({ code, subject }) => el('li', {}, reasonText({ code, subject })))
            )
          )
        : null,
      el(
        'div',
        { class: 'actions' },
        button('back', t('deployments.all'), back),
        phase === 'shadow'
          ? button('deployment-approve-live', t('deployments.approveLive'), approveLive)
          : null,
        phase === 'shadow' || phase === 'trial'
          ? button('deployment-stop', t('deployments.stop'), stop)
          : null,
        phase !== 'rolled-back'
          ? button('deployment-rollback', t('deployments.rollback'), rollback)
          : null
      ),
      verdicts.length > 0
        ? el(
            'section',
            { 'aria-label': t('deployments.verdicts') },
            el('h2', {}, t('deployments.verdicts')),
            muted(t('deployments.verdictsNote')),
            el(
              'ul',
              {},
              verdicts.map(({ id, outcome, nature, origin }) =>
                el(
                  'li',
                  { class: 'actions' },
                  el('span', {}, `${id} · ${outcome} · ${nature} · ${origin}`),
                  button(`deployment-qualify:${id}`, t('deployments.qualify'), () => qualify(id))
                )
              )
            )
          )
        : null,
      mayAssign
        ? el(
            'section',
            { 'aria-label': t('deployments.assignments') },
            el('h2', {}, t('deployments.assignments')),
            unitField,
            outcomeField,
            costField,
            el(
              'div',
              { class: 'actions' },
              button('deployment-assign', t('deployments.assign'), () =>
                assign(read(unitField, 'deployment-unit'))
              ),
              button('deployment-record', t('deployments.recordOutcome'), () => {
                const cost = Number(read(costField, 'deployment-cost'))
                const shown = read(outcomeField, 'deployment-outcome')
                recordOutcome({
                  unitId: read(unitField, 'deployment-unit'),
                  kind: ['agree', 'disagree', 'critical', 'passed', 'failed'].includes(shown)
                    ? shown
                    : null,
                  costMicros:
                    read(costField, 'deployment-cost') === '' || !Number.isFinite(cost) || cost < 0
                      ? null
                      : Math.round(cost * 1_000_000)
                })
              })
            )
          )
        : null,
      assignmentCount > 0
        ? table(
            t('deployments.assignments'),
            [t('deployments.unitId'), t('deployments.arm'), t('deployments.outcome')],
            assignments.map(({ unitId, arm, outcome }) => [
              unitId,
              t(`deployments.arm.${arm}`),
              outcome
                ? `${outcome.kind}${outcome.afterRollback ? ` · ${t('deployments.afterRollback')}` : ''}`
                : t('deployments.noOutcome')
            ])
          )
        : null,
      assignmentCount > context.pageSize
        ? el(
            'div',
            { class: 'actions' },
            button('deployment-previous', t('previous'), () => turnPage(-1)),
            button('deployment-next', t('next'), () => turnPage(1))
          )
        : null,
      el(
        'section',
        { 'aria-label': t('deployments.events') },
        el('h2', {}, t('deployments.events')),
        el(
          'ul',
          {},
          events.map(({ type, at, by, subject }) =>
            el('li', {}, `${values.time(at)} · ${type} · ${by}${subject ? ` · ${subject}` : ''}`)
          )
        )
      )
    )
  ]
}
