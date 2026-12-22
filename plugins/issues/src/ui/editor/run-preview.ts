import { button, element, field, form, group, note, primary, split } from '../controls.js'
import type { CapSummary, WorkflowRunPreview } from '../../workflows/workflow-run-types'
import { checkbox } from './dom'
import { t } from './editor-text'
import type { PanelContext } from './panel-context'
import {
  approvedPlanSummaries,
  defaultTickedIssues,
  summarizeRunOnThese
} from './start-preview-model'

type Preview = { workflowRev: number; items: WorkflowRunPreview[]; capSummary: CapSummary }

function startList(context: PanelContext, workflow: string, preview: Preview): HTMLElement[] {
  const ticked = defaultTickedIssues(preview.items)
  const summary = element('div', { class: 'wf-group', 'aria-live': 'polite' })
  const chosen = (): WorkflowRunPreview[] =>
    preview.items.filter((item) => ticked.has(item.issueId))
  const start = button(
    t('Start reviewed runs'),
    () =>
      context.save(
        'workflow.runs.start',
        {
          workflow,
          workflowRev: preview.workflowRev,
          items: chosen().map((item) => ({
            issue: item.issueId,
            stepId: item.stepId,
            planHash: item.plan?.hash ?? null
          }))
        },
        'Runs'
      ),
    'primary'
  )
  const summarize = (): void => {
    const items = chosen()
    const counts = summarizeRunOnThese(items, preview.capSummary)
    start.toggleAttribute('disabled', items.length === 0)
    const plans = approvedPlanSummaries(items)
    summary.replaceChildren(
      ...(plans.length
        ? [
            element('p', {}, t('You approve:')),
            element(
              'ul',
              {},
              plans.map((plan) => element('li', {}, plan))
            )
          ]
        : []),
      note(
        t('{selected} selected: {now} start now, {waiting} wait in line, {held} held.', {
          selected: counts.selected,
          now: counts.startNow,
          waiting: counts.waiting,
          held: counts.heldForBranch
        })
      ),
      note(
        t('Slots in use: {workflow} of {workflowMax} here, {host} of {hostMax} on this host.', {
          workflow: preview.capSummary.workflowActive,
          workflowMax: preview.capSummary.workflowMax,
          host: preview.capSummary.hostActive,
          hostMax: preview.capSummary.hostMax
        })
      )
    )
  }
  const rows = preview.items.map((item) => {
    const row = checkbox(`${item.issueId} ${item.title}`, ticked.has(item.issueId), (on) => {
      if (on) {
        ticked.add(item.issueId)
      } else {
        ticked.delete(item.issueId)
      }
      summarize()
    })
    if (!item.startable) {
      row.querySelector('input')?.setAttribute('disabled', '')
    }
    const reason =
      item.blockedBy ??
      (item.heldBy === 'branch'
        ? t('Filed from unmerged branch {branch}, so it will be held.', {
            branch: item.branch ?? ''
          })
        : '')
    return element('li', {}, row, reason && note(reason))
  })
  summarize()
  const canStart = context.owner && preview.items.some((item) => item.startable)
  return [
    element('ul', { class: 'wf-preview' }, rows),
    summary,
    ...(canStart ? [group('actions', start)] : [])
  ]
}

/** Preview of manual runs for chosen issues; starting sends back exactly what was shown. */
export function runPreview(
  context: PanelContext,
  workflow: string
): { node: HTMLElement; checkMatches: () => unknown } {
  const output = element('div', { class: 'wf-group', 'aria-live': 'polite' })
  const show = async (issues: string[]): Promise<void> => {
    const preview: Preview = await context.call('workflow.preview', { workflow, issues })
    output.replaceChildren(
      element('h2', {}, t('Run preview')),
      ...(preview.items.length
        ? startList(context, workflow, preview)
        : [note(t('No issues match.'))])
    )
  }
  const editor = form(
    (values: { ids: string }) => context.perform(() => show(split(values.ids))),
    group(
      'fields',
      field('ids', t('Issue IDs'), '', { required: true, placeholder: t('Separate with commas') }),
      primary(t('Preview runs'))
    )
  )
  const checkMatches = () =>
    context.perform(async () => {
      const matches: { issues: string[] } = await context.call('workflow.matches', { workflow })
      const input = editor.querySelector('input')
      if (input) {
        input.value = matches.issues.join(', ')
      }
      await show(matches.issues)
    })
  return { node: element('div', { class: 'wf-group' }, editor, output), checkMatches }
}
