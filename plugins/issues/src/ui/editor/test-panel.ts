import { button, element } from '../controls.js'
import type { WorkflowDryRun } from '../../workflows/workflow-run-types'
import type { WorkflowDefinition } from '../../workflows/workflow-types'
import { labelled, selectInput, textInput, type Option } from './dom'
import { t } from './editor-text'
import type { PanelContext } from './panel-context'

/** What the reader chose and was told; kept by the editor so a redraw keeps it. */
export type TestState = {
  issue: string
  assume: Record<string, string>
  result: WorkflowDryRun | null
  error: string
}
export const newTestState = (): TestState => ({ issue: '', assume: {}, result: null, error: '' })

type Assumable = { stepId: string; options: readonly [Option, ...Option[]] }

type Props = {
  context: PanelContext
  state: TestState
  definition: WorkflowDefinition
  issues: readonly Option[]
  request: () => { workflow: string; yaml: string }
  redraw: () => void
}

function resultLines(result: WorkflowDryRun): string[] {
  const winner = result.winner
    ? t('This workflow wins: number {position} in the list, with {matching} matching in all.', {
        position: result.winner.position,
        matching: result.winner.matching
      })
    : t('No workflow would take this issue.')
  const approval =
    result.approval &&
    (result.approval.mode === 'ask'
      ? t('It asks first. The card would read: {summary}', { summary: result.approval.summary })
      : t('It starts automatically: {summary}', { summary: result.approval.summary }))
  return [
    winner,
    result.alsoRuns.length
      ? t('Also runs alongside: {names}.', { names: result.alsoRuns.join(', ') })
      : '',
    result.skip ?? '',
    result.guard,
    ...result.path.map((entry) => `${entry.stepId}: ${entry.explanation}`),
    approval ?? '',
    result.cap,
    result.hold ?? ''
  ].filter(Boolean)
}

/** A dry run against one issue: pick it, assume how work and waits end, read what would happen. */
export function testPanel(props: Props): HTMLElement {
  const { context, state, definition, redraw } = props
  let attempt = 0
  const run = async (): Promise<void> => {
    if (!state.issue) {
      return
    }
    const current = ++attempt
    try {
      const result: WorkflowDryRun = await context.call('workflow.test', {
        ...props.request(),
        issue: state.issue,
        ...(Object.keys(state.assume).length > 0 ? { assume: state.assume } : {})
      })
      if (current !== attempt) {
        return
      }
      state.result = result
      state.error = ''
    } catch (error) {
      state.result = null
      state.error = error instanceof Error ? error.message : t('Could not run the test.')
    }
    redraw()
  }
  const assumable = Object.entries(definition.steps).flatMap<Assumable>(([stepId, step]) => {
    if (step.type === 'action') {
      return [
        {
          stepId,
          options: [
            ['done', t('Done')],
            ['failed', t('Failed')]
          ] as const
        }
      ]
    }
    if (step.type === 'wait') {
      return [
        {
          stepId,
          options: [
            ['met', t('Met')],
            ['not_met', t('Not met')]
          ] as const
        }
      ]
    }
    return []
  })
  const issue = textInput(state.issue, (value) => (state.issue = value.trim()), {
    suggestions: props.issues
  })
  issue.dataset.focus = 'test:issue'
  const start = button(t('Run test'), () => void run(), 'primary')
  start.dataset.focus = 'test:run'
  return element(
    'div',
    { class: 'wf-group' },
    element('h2', {}, t('Test workflow')),
    element('p', { class: 'muted' }, t('Nothing is started.')),
    labelled(t('Test against'), issue),
    assumable.map(({ stepId, options }) =>
      labelled(
        t('Assume for {step}', { step: stepId }),
        selectInput(state.assume[stepId] ?? options[0][0], options, (value) => {
          state.assume[stepId] = value
          void run()
        })
      )
    ),
    element('div', { class: 'actions' }, start),
    element(
      'div',
      { 'aria-live': 'polite' },
      state.error && element('p', { class: 'wf-error' }, state.error),
      state.result &&
        element(
          'ol',
          { class: 'wf-result' },
          resultLines(state.result).map((line) => element('li', {}, line))
        )
    )
  )
}
