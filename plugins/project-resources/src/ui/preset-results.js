import { button, element } from './panel-element.js'
import { resultText, stepFacts, stepName } from './preset-description.js'
import { startButtons } from './start-history.js'

/** A shell runs the person's own startup files, which nobody here can look into. */
function terminalQuestion({ step }, { t, workspace, startTerminal, keepClosed }) {
  const question = t(
    "Start a blank terminal in {workspace}? Your shell's own startup files run. Quirky runs no command.",
    { workspace }
  )
  return element(
    'div',
    {
      class: 'actions',
      role: 'group',
      tabindex: '-1',
      'aria-label': question,
      'data-control': 'preset-question'
    },
    element('p', { class: 'question' }, question),
    button(t('Start terminal'), 'preset-terminal-now', () => startTerminal(step), {
      class: 'primary'
    }),
    button(t('Cancel'), 'preset-terminal-cancel', () => keepClosed(step), { class: 'quiet' })
  )
}

/** Only what helps with the state that the entry is in. */
function resultButtons(row, run, view) {
  const { t, isWorking, tryAgain, choose, askTerminal, reviewStart, starts } = view
  const { step, status, reason, start, canTryAgain } = row
  const name = stepName(row, view)
  const act = (label, control, click, attributes = {}) =>
    button(t(label), `preset-${control}:${step.id}`, click, {
      class: 'quiet',
      'aria-label': `${t(label)}: ${name}`,
      'aria-disabled': isWorking ? 'true' : null,
      ...attributes
    })
  if (status === 'review') {
    const waits = run.canStart
      ? {}
      : { disabled: '', 'aria-describedby': `preset-waits-${step.id}` }
    return step.kind === 'terminal'
      ? [act('Start terminal', 'terminal', () => askTerminal(step), waits)]
      : [act('Review start', 'review', () => reviewStart(row), waits)]
  }
  if (status === 'reused' && reason === 'elsewhere') {
    return [
      act('Use this tab', 'use', () => choose(step, 'use')),
      act('Open the page', 'page', () => choose(step, 'open'))
    ]
  }
  if (step.kind === 'agent' && start && !canTryAgain) {
    return startButtons(start, { t, ...starts })
  }
  return canTryAgain ? [act('Try again', 'again', () => tryAgain(step))] : []
}

function resultRow(row, run, view) {
  const { t, asked, liveNode } = view
  const { step, entry, status } = row
  const buttons = run.isCurrent && asked !== step.id ? resultButtons(row, run, view) : []
  return element(
    'li',
    { 'data-step': step.id, 'data-state': status, tabindex: '-1' },
    element(
      'div',
      { class: 'row' },
      element(
        'div',
        { class: 'about' },
        element('strong', {}, stepName(row, view)),
        stepFacts(row, view),
        element('p', { 'data-status': '' }, resultText(row, view)),
        status === 'review' && !run.canStart
          ? element(
              'p',
              { class: 'hint', id: `preset-waits-${step.id}` },
              t('Open the required items first.')
            )
          : null,
        status === 'shown' && entry ? liveNode({ entry }) : null
      ),
      buttons.length > 0 ? element('div', { class: 'actions' }, ...buttons) : null
    ),
    asked === step.id ? terminalQuestion(row, view) : null
  )
}

export const progressText = ({ done, total, workspaceName }, t) =>
  t('{done} of {total} ready in {workspace}. The tabs are in {workspace}.', {
    done,
    total,
    workspace: workspaceName
  })

/** What became of every entry, with one action for each that still needs one. */
export function presetResults(run, view) {
  const { t, isWorking, goOn, previewAgain, close } = view
  const waits = isWorking ? 'true' : null
  return [
    element('h3', { tabindex: '-1' }, run.name),
    run.isCurrent
      ? null
      : element(
          'p',
          { class: 'problem' },
          t('Something changed after you reviewed this. Preview it again.')
        ),
    element('ol', { 'aria-label': run.name }, ...run.steps.map((row) => resultRow(row, run, view))),
    element(
      'div',
      { class: 'actions' },
      run.isCurrent && !run.isComplete
        ? button(t('Continue'), 'preset-go-on', goOn, { class: 'primary', 'aria-disabled': waits })
        : null,
      button(t('Preview again'), 'preset-look', previewAgain, { 'aria-disabled': waits }),
      button(t('Close'), 'preset-close', close, { class: 'quiet' })
    )
  ].filter(Boolean)
}
