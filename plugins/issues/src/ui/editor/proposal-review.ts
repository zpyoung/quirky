import { button, element, group, heading, note, time } from '../controls.js'
import type { WorkflowDetail } from '../../workflows/workflow-run-types'
import { diffView } from './diff-view'
import { t } from './editor-text'
import type { PanelContext } from './panel-context'

/** A proposed revision as a diff against the live file; both buttons name the proposal on screen. */
export function proposalReview(
  context: PanelContext,
  workflow: string,
  proposed: NonNullable<WorkflowDetail['proposed']>,
  liveYaml: string
): HTMLElement {
  const { rev, contentHash, yaml } = proposed
  const review = (decision: 'accept' | 'reject') =>
    context.save('workflow.review', { workflow, rev, contentHash, decision })
  return element(
    'article',
    {},
    heading(t('Proposed revision {rev}', { rev })),
    note(t('Proposed {time}', { time: time(proposed.createdAt) })),
    proposed.proposesEnable && note(t('Accepting this revision also enables the rule.')),
    diffView(liveYaml, yaml),
    group(
      'actions',
      button(t('Accept revision'), () => review('accept'), 'primary'),
      button(t('Reject revision'), () => review('reject'))
    )
  )
}
