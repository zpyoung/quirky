import { button, code, details, element, group, meta, note, time, words } from '../controls.js'
import type {
  WorkflowEvent,
  WorkflowRunDetail,
  WorkflowStepView
} from '../../workflows/workflow-run-types'
import { newCanvasView, workflowCanvas } from './canvas'
import { workflowSelectedStepId, workflowSelectionKeyOfStep } from './canvas-layout'
import { confirmed } from './confirm'
import { workflowStepKindLine, workflowStepSummary } from './editor-model'
import { t } from './editor-text'
import type { PanelContext } from './panel-context'
import {
  workflowHoldText,
  workflowRunNodeStatus,
  workflowStepOutputLabel,
  workflowStepStateLabel
} from './run-status'
import { formatWorkflowSpan, formatWorkflowTimeLeft } from './run-time'
import { stepList } from './step-list'

const CANCELLABLE = ['held', 'pending', 'active', 'waiting', 'queued']

function actorLabel(actor: WorkflowEvent['actor']): string {
  if (actor.kind === 'agent') {
    return actor.tool
  }
  return actor.kind === 'human' ? t('A person') : t('An agent')
}

function stepDetails(
  context: PanelContext,
  run: WorkflowRunDetail,
  step: WorkflowStepView
): HTMLElement {
  const { owner, save, open } = context
  const shape = run.definition.steps[step.stepId]
  const row = (label: string, ...content: unknown[]): HTMLElement =>
    element('div', {}, element('small', { class: 'muted' }, label), element('div', {}, ...content))
  const left = step.waitUntil === null ? null : formatWorkflowTimeLeft(step.waitUntil, Date.now())
  const filed = step.result?.filedIssueId
  const attempts = step.attempts.map((attempt) =>
    [
      time(attempt.startedAt),
      attempt.endedAt === null ? '' : formatWorkflowSpan(attempt.endedAt - attempt.startedAt),
      attempt.outcome ? words(attempt.outcome) : '',
      attempt.reason ?? ''
    ]
      .filter(Boolean)
      .join(' · ')
  )
  return element(
    'div',
    { class: 'wf-group' },
    element('h2', {}, step.stepId),
    shape && note(`${workflowStepKindLine(shape)} · ${workflowStepSummary(shape)}`),
    row(t('State'), workflowStepStateLabel(step.state)),
    step.output &&
      row(
        t('Output'),
        workflowStepOutputLabel(step.output),
        step.outputReason ? ` · ${step.outputReason}` : ''
      ),
    step.needsAttention &&
      row(
        t('Needs attention'),
        step.needsAttention === 'stuck-pipeline'
          ? t('A stage is waiting on you. The slot stays held until it ends.')
          : t('It is unclear whether this started. The slot stays held until it is sorted out.')
      ),
    step.plan && row(t('Plan'), step.plan.summary),
    step.resource && row(t('Started work'), step.resource.label),
    step.result?.prUrl && row(t('Pull request'), step.result.prUrl),
    filed &&
      row(
        t('Filed issue'),
        button(filed, () => open(filed))
      ),
    step.result?.error && row(t('Error'), step.result.error),
    step.waitUntil !== null && row(t('Times out'), time(step.waitUntil), left ? ` · ${left}` : ''),
    element('h3', {}, t('Attempts')),
    attempts.length === 0
      ? note(t('This step has not started.'))
      : element(
          'ol',
          {},
          attempts.map((line) => element('li', {}, line))
        ),
    owner &&
      step.state === 'failed' &&
      button(t('Retry from this step'), () =>
        save('workflow.runs.retry', { runId: run.id, stepId: step.stepId })
      )
  )
}

function runActions(context: PanelContext, run: WorkflowRunDetail): HTMLElement {
  const { owner, save } = context
  const runId = run.id
  const command = (label: string, action: string, params: Record<string, unknown> = { runId }) =>
    button(label, () => save(`workflow.runs.${action}`, params))
  const stepId = run.cursorStepId
  return group(
    'actions',
    owner && run.state === 'failed' && command(t('Retry'), 'retry'),
    owner &&
      run.state === 'waiting' &&
      stepId &&
      confirmed(
        t('Continue'),
        t('The run moves on as if the wait was met. It is recorded as your override.'),
        () => save('workflow.runs.continue', { runId, stepId })
      ),
    owner && run.state === 'held' && command(t('Release now'), 'release', { runId, mode: 'now' }),
    owner &&
      run.state === 'held' &&
      command(t('Release against base'), 'release', { runId, mode: 'against-base' }),
    owner &&
      CANCELLABLE.includes(run.state) &&
      confirmed(t('Cancel run'), t('Work that already started keeps running.'), () =>
        save('workflow.runs.cancel', { runId })
      )
  )
}

/** One run drawn on the graph of its pinned revision, with its history and pending decisions. */
export async function runDetail(context: PanelContext): Promise<Node[]> {
  const { call, id, reviewer, save, go, open } = context
  const { run }: { run: WorkflowRunDetail } = await call('workflow.runs.get', { runId: id })
  const listed: { workflows: { uid: string; slug: string }[] } = await call('workflow.list')
  const slug = listed.workflows.find((workflow) => workflow.uid === run.workflowUid)?.slug
  const view = newCanvasView()
  const status = workflowRunNodeStatus(run)
  const graph: HTMLElement = element('div', { class: 'wf-main' })
  const inspector = element('div', { class: 'wf-inspector' })
  let selected = run.cursorStepId

  const select = (key: string): void => {
    selected = workflowSelectedStepId(key)
    draw()
  }
  function draw(): void {
    const focused = document.activeElement?.getAttribute('data-focus')
    graph.replaceChildren(
      workflowCanvas({
        definition: run.definition,
        view,
        selected: selected === null ? null : workflowSelectionKeyOfStep(selected),
        nodeStatus: status,
        onSelect: select
      }),
      stepList(run.definition, select, false)
    )
    const step = run.steps.find((entry) => entry.stepId === selected)
    inspector.replaceChildren(
      step ? stepDetails(context, run, step) : note(t('Select a step that ran to see its details.'))
    )
    if (focused) {
      graph.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)?.focus()
    }
  }
  draw()

  const { offer, failure } = run
  return [
    group(
      'actions',
      button(t('Back to history'), () => go('Runs')),
      button(run.issueId, () => open(run.issueId)),
      slug && button(t('Open workflow'), () => go('Rule', slug))
    ),
    element('h1', {}, run.workflowName),
    meta(
      words(run.state),
      words(run.origin),
      run.stateReason,
      t('Revision {rev}', { rev: run.workflowRev })
    ),
    note(run.issueTitle),
    failure &&
      element(
        'article',
        { class: 'wf-warning' },
        t('Failed at {step}: {reason}', { step: failure.stepId, reason: failure.reason })
      ),
    run.holds.length > 0 &&
      element(
        'article',
        {},
        element('h2', {}, t('Holds')),
        element(
          'ul',
          {},
          run.holds.map((hold) => element('li', {}, workflowHoldText(hold, run)))
        )
      ),
    offer &&
      element(
        'article',
        {},
        element('h2', {}, t('Offer')),
        note(words(offer.status)),
        element('p', {}, offer.plan?.summary ?? t('Waits for your approval')),
        reviewer &&
          offer.status === 'open' &&
          group(
            'actions',
            button(
              t('Approve'),
              () => save('workflow.runs.approve', { offerId: offer.id }),
              'primary'
            ),
            button(t('Dismiss'), () =>
              save('workflow.runs.dismiss', { runId: run.id, offerId: offer.id })
            )
          )
      ),
    runActions(context, run),
    element('div', { class: 'wf-workspace' }, graph, inspector),
    element('h2', {}, t('Events')),
    run.events.length === 0
      ? note(t('Nothing has happened in this run yet.'))
      : element(
          'ol',
          { class: 'wf-timeline' },
          run.events.map((event) =>
            element(
              'li',
              { 'aria-current': event.stepId === run.cursorStepId ? 'step' : undefined },
              element('div', {}, event.summary),
              meta(time(event.at), actorLabel(event.actor), event.stepId)
            )
          )
        ),
    details(t('Raw run record'), code(run))
  ].filter((node): node is HTMLElement => node instanceof Node)
}
