import { button, element } from '../controls.js'
import {
  WORKFLOW_PALETTE,
  isStartWorkKind,
  workflowKindLabel,
  workflowPaletteGroupLabel,
  type WorkflowPaletteGroup,
  type WorkflowPaletteKind
} from './editor-model'
import { t } from './editor-text'

const GROUPS: readonly WorkflowPaletteGroup[] = [
  'conditions',
  'startWork',
  'waits',
  'issueActions',
  'notify'
]

/** The step types that can be added, grouped; an Also runs workflow cannot start work. */
export function stepPalette(
  claimsIssue: boolean,
  onPick: (kind: WorkflowPaletteKind) => void,
  onClose: () => void
): HTMLElement {
  const node = element(
    'div',
    { class: 'wf-palette', role: 'group', 'aria-label': t('Add step') },
    GROUPS.map((group) =>
      element(
        'div',
        { class: 'actions' },
        element('small', { class: 'muted' }, workflowPaletteGroupLabel(group)),
        WORKFLOW_PALETTE.filter((item) => item.group === group).map((item) => {
          const pick = button(workflowKindLabel(item.kind), () => onPick(item.kind))
          if (!claimsIssue && isStartWorkKind(item.kind)) {
            pick.setAttribute('disabled', '')
            pick.title = t("Also runs workflows can't start work")
          }
          return pick
        })
      )
    ),
    button(t('Close'), onClose)
  )
  node.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    }
  })
  return node
}
