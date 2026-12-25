import { button, element } from './panel-element.js'

export const OPEN_ON_OWNER = 'Open presets on the computer that has this project.'

const hint = (text) => element('p', { class: 'hint' }, text)

const countOf = (count, t) => (count === 1 ? t('1 entry') : t('{count} entries', { count }))

/** Names every terminal and agent that may still be open, because deleting it stops none. */
function deleteQuestion({ name, unresolved, changed }, { t, agentName, confirm, cancel }) {
  const question = [
    t('Delete {name}? Open tabs and agents stay as they are.', { name }),
    ...unresolved.map(({ step, workspaceName }) =>
      t("It isn't known if {title} started. Look in {workspace}.", {
        title: step.kind === 'terminal' ? step.title : agentName(step.agent),
        workspace: workspaceName
      })
    )
  ].join(' ')
  return element(
    'div',
    {
      class: 'actions',
      role: 'group',
      tabindex: '-1',
      'aria-label': question,
      'data-control': 'preset-question'
    },
    changed
      ? element(
          'p',
          { class: 'problem', role: 'alert' },
          t('This preset changed somewhere else. Check it before you delete it.')
        )
      : null,
    element('p', { class: 'question' }, question),
    button(t('Delete'), 'preset-delete-now', confirm, { class: 'danger' }),
    button(t('Cancel'), 'preset-keep', cancel, { class: 'quiet' })
  )
}

function presetRow(preset, view) {
  const { t, canEdit, deleting, open, edit, askDelete } = view
  const { id, name, entries } = preset
  const act = (label, control, describe, run) =>
    button(t(label), `preset-${control}:${id}`, () => run(preset), {
      class: 'quiet',
      'aria-label': t(describe, { name })
    })
  return element(
    'li',
    { 'data-step': id, 'data-preset': id, tabindex: '-1' },
    element(
      'div',
      { class: 'row' },
      element(
        'div',
        { class: 'about' },
        element('strong', {}, name),
        element('p', { class: 'meta' }, countOf(entries, t))
      ),
      element(
        'div',
        { class: 'actions' },
        ...(canEdit
          ? [
              act('Open preset', 'open', 'Open preset {name}', open),
              act('Edit', 'edit', 'Edit {name}', edit),
              act('Delete', 'delete', 'Delete {name}', askDelete)
            ]
          : [act('Preview', 'open', 'Preview {name}', open)])
      )
    ),
    deleting?.id === id ? deleteQuestion(deleting, view) : null
  )
}

function unfinishedNotice({ runId, name, workspaceName, ...run }, { t, goOn }) {
  return element(
    'div',
    { class: 'row', 'data-unfinished': runId },
    element(
      'p',
      { class: 'about' },
      t("{name} didn't finish opening in {workspace}.", { name, workspace: workspaceName })
    ),
    button(t('Continue'), `preset-continue:${runId}`, () => goOn({ runId, ...run }), {
      'aria-label': t('Continue opening {name} in {workspace}', { name, workspace: workspaceName })
    })
  )
}

/** Every preset of the project. `listed` is null until it was read. */
export function presetList({ listed, isFailed }, view) {
  const { t, canEdit } = view
  if (!listed) {
    return [hint(t(isFailed ? "Couldn't read the presets. Refresh to try again." : 'Loading…'))]
  }
  const { items, unfinished = [] } = listed
  const notices = unfinished.flatMap((run) => {
    const preset = items.find(({ id }) => id === run.presetId)
    return preset ? [unfinishedNotice({ ...run, name: preset.name }, view)] : []
  })
  return [
    canEdit ? null : hint(t(OPEN_ON_OWNER)),
    ...notices,
    items.length > 0
      ? element(
          'ul',
          { 'aria-label': t('Presets') },
          ...items.map((preset) => presetRow(preset, view))
        )
      : hint(t('No presets yet. Save the resources and tools you use together.'))
  ].filter(Boolean)
}
