import { button, element } from './panel-element.js'
import { noteTexts, outcomeText, stepFacts, stepName } from './preset-description.js'
import { OPEN_ON_OWNER } from './preset-list.js'
import { picker } from './start-draft.js'

const hint = (text, attributes = {}) => element('p', { class: 'hint', ...attributes }, text)

function previewRow(row, view) {
  return element(
    'li',
    { 'data-outcome': row.outcome },
    element('strong', {}, stepName(row, view)),
    stepFacts(row, view),
    element('p', { 'data-status': '' }, outcomeText(row, view)),
    ...noteTexts(row, view).map((text) => element('p', { class: 'meta', 'data-note': '' }, text))
  )
}

/** The first required entry that keeps everything else from opening. */
const blockerOf = ({ steps }) =>
  steps.find(
    ({ step, outcome, reason }) =>
      step.required &&
      (outcome === 'missing' || (outcome === 'skipped' && reason !== 'start_unresolved'))
  )

/** Why the shown preview can't be opened, or null when it can. */
function whyNot(reply, view) {
  const { t, workspace } = view
  if (reply.neverOpened) {
    return t('Open {workspace} once first, so its setup and default tabs come first.', {
      workspace
    })
  }
  const blocker = blockerOf(reply)
  return blocker
    ? t("{name} is required and isn't available. Nothing was opened.", {
        name: stepName(blocker, view)
      })
    : null
}

const openLabel = (count, t) =>
  count === 0 ? t('Finish') : count === 1 ? t('Open 1 item') : t('Open {count} items', { count })

function openButton({ reply, isAsking, isOpening, isStale }, problem, { t, open, look }) {
  // It stays focusable while someone answers, so the keyboard doesn't lose its place.
  const waits = { class: 'primary', 'aria-disabled': isAsking || isOpening ? 'true' : null }
  return isStale
    ? button(t('Preview again'), 'preset-look', look, waits)
    : button(openLabel(reply.toOpen, t), 'preset-open-now', open, {
        ...waits,
        disabled: problem ? '' : null,
        'aria-describedby': problem ? 'preset-problem' : null
      })
}

/** Everything that opening it would do, before anything is done. */
export function presetPreview(preview, places, view) {
  const { t, canEdit, change, cancel } = view
  const { name, place, reply, isAsking, isOpening, isStale } = preview
  const heading = element('h3', { tabindex: '-1' }, t('Preview of {name}', { name: name ?? '' }))
  if (places.length === 0) {
    return [
      heading,
      hint(t('This project has no folder or worktree to open a preset in.')),
      button(t('Close'), 'preset-close', cancel, { class: 'quiet' })
    ]
  }
  const problem = reply && !isStale ? whyNot(reply, view) : null
  return [
    heading,
    picker(
      t('Where'),
      'preset-where',
      places.map((one) => ({ id: one.place, text: one.name })),
      place,
      change,
      { disabled: isOpening ? '' : null }
    ),
    ...(reply
      ? [
          element(
            'ol',
            { 'aria-label': t('What each entry would do') },
            ...reply.steps.map((row) => previewRow(row, view))
          ),
          hint(
            t(
              "Opens tabs in {workspace}. Your open tabs, edits and layout stay as they are. Setup and startup commands aren't run.",
              { workspace: view.workspace }
            )
          )
        ]
      : []),
    problem ? element('p', { class: 'problem', id: 'preset-problem' }, problem) : null,
    canEdit ? null : hint(t(OPEN_ON_OWNER)),
    element(
      'div',
      { class: 'actions' },
      canEdit && (reply || isStale) ? openButton(preview, problem, view) : null,
      !reply && !isStale && !isAsking ? button(t('Preview again'), 'preset-look', view.look) : null,
      button(t(canEdit ? 'Cancel' : 'Close'), 'preset-close', cancel, {
        class: 'quiet',
        'aria-disabled': isOpening ? 'true' : null
      })
    )
  ].filter(Boolean)
}
