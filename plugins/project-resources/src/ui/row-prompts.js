import { isCopyable } from './exact-copy-description.js'
import { button, element } from './panel-element.js'
import { nameOf } from './resource-name.js'

const FIELDS = {
  rename: [{ key: 'label', name: 'Name', max: 200 }],
  note: [
    { key: 'description', name: 'What it is', max: 2000, lines: 3 },
    { key: 'assumption', name: 'What to assume', max: 1000, lines: 2 },
    { key: 'sourceRevision', name: 'Version or commit it describes', max: 200 }
  ],
  place: [
    { key: 'purpose', name: 'Why it matters here', max: 300 },
    { key: 'label', name: 'Name in this collection (optional)', max: 200 },
    { key: 'note', name: 'Note for this collection (optional)', max: 2000, lines: 3 }
  ],
  link: [
    { key: 'purpose', name: 'Why it matters for this work', max: 300 },
    { key: 'note', name: 'Note for this work (optional)', max: 2000, lines: 3 }
  ]
}
const HINTS = {
  note: 'Every collection in this project or folder shows this note. It stays when a workspace is removed.',
  place: 'Only this collection shows these.',
  link: 'Only this link shows these.'
}

/** Enter saves a single line. A longer text needs a modifier, because Enter starts a new line. */
export function editorKeys(save, cancel) {
  return (event) => {
    if (event.isComposing) {
      return
    }
    const multiline = event.target.tagName === 'TEXTAREA'
    if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      save()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      cancel()
    }
  }
}

/** `scope` tells apart two forms that are open in one row. */
const controlOf = ({ scope = '' }, name) => `${scope}${name}`

function field({ key, name, max, lines }, open, row, { t, save, cancel }) {
  const input = element(lines ? 'textarea' : 'input', {
    ...(lines ? { rows: String(lines) } : { type: 'text' }),
    maxlength: String(max),
    'data-control': controlOf(open, key),
    placeholder: open.kind === 'rename' ? row.entry.source.name : null,
    input: () => {
      open.values[key] = input.value
      open.operationId = crypto.randomUUID()
    },
    keydown: editorKeys(save, cancel)
  })
  input.value = open.values[key]
  return element('label', { class: 'field' }, element('span', {}, t(name)), input)
}

function changedNotice(open, row, t) {
  if (open.gone) {
    return t('This was removed somewhere else. Your text is kept here so you can copy it.')
  }
  if (!open.changed) {
    return null
  }
  return open.kind === 'rename'
    ? t('This was renamed “{name}” somewhere else. Your text is kept. Save again to use it.', {
        name: nameOf(row.entry)
      })
    : t('This changed somewhere else, as shown above. Your text is kept. Save again to use it.')
}

export function rowForm(open, row, actions) {
  const { t, save, cancel } = actions
  const notice = changedNotice(open, row, t)
  return element(
    'div',
    { class: 'form' },
    ...FIELDS[open.kind].map((entry) => field(entry, open, row, actions)),
    HINTS[open.kind] ? element('p', { class: 'hint' }, t(HINTS[open.kind])) : null,
    notice ? element('p', { class: 'problem', role: 'alert' }, notice) : null,
    element(
      'div',
      { class: 'actions' },
      open.gone ? null : button(t('Save'), controlOf(open, 'save'), save, { class: 'primary' }),
      button(t(open.gone ? 'Close' : 'Cancel'), controlOf(open, 'cancel'), cancel, {
        class: 'quiet'
      })
    )
  )
}

const namesOf = (placements, language) =>
  new Intl.ListFormat(language).format(placements.map(({ collectionName }) => collectionName))

/** Says which work loses a link, or null when none does. */
export function linksLost(associations, { t, language }) {
  return associations.length > 0
    ? t('Its links to this work are removed: {places}.', {
        places: new Intl.ListFormat(language).format(associations.map(({ name }) => name))
      })
    : null
}

function removalText(open, { entry, placements, associations }, { t, language }) {
  const sentences = [
    open.changed
      ? t('This changed to “{name}” somewhere else. Remove it anyway?', { name: nameOf(entry) })
      : t("Remove this from the list? The original isn't changed.")
  ]
  if (placements.length > 0) {
    const collections = namesOf(placements, language)
    sentences.push(
      t('It also leaves these collections, with what each says about it: {collections}.', {
        collections
      })
    )
  }
  sentences.push(linksLost(associations, { t, language }))
  if (entry.guidance) {
    sentences.push(t('Its shared note is deleted.'))
  }
  if (isCopyable(entry)) {
    sentences.push(t('Any exact copies of it stay until you delete them or they expire.'))
  }
  return sentences.filter(Boolean).join(' ')
}

function leavingText(open, { membership, placements }, { t, language, collection }) {
  const others = placements.filter(({ membershipId }) => membershipId !== membership.id)
  const { name } = collection
  return [
    open.changed
      ? t('This changed somewhere else, as shown above. Remove it from “{name}” anyway?', { name })
      : t('Remove this from “{name}”? Its reason, name and note there are deleted.', { name }),
    others.length > 0
      ? t('It stays in {collections}.', { collections: namesOf(others, language) })
      : t('No other collection has it. It stays in All resources, with its shared note.')
  ].join(' ')
}

function moveText(open, row, { t, titleOf }) {
  const name = titleOf(row.membership.id)
  const other = open.after && titleOf(open.after)
  const question = other
    ? t('Move “{name}” after “{other}”?', { name, other })
    : t('Move “{name}” to the top?', { name })
  return open.changed ? `${t('The order changed somewhere else.')} ${question}` : question
}

const RELINKS = {
  accept: 'Accept what is there now?',
  follow: 'Point this to {place}, where the original is now?',
  successor: 'Point this to “{place}”, which replaced it?',
  any_checkout: 'Look for this in any checkout?',
  choose: 'Point this to “{place}”?'
}

function relinkText(open, { placements, associations, inherited }, { t, language }) {
  const { repair, reason, place } = open.replacement
  const names = [
    ...placements.map(({ collectionName }) => collectionName),
    ...[...associations, ...inherited].map(({ name }) => name)
  ]
  const uses = [...new Set(names)]
  return [
    open.changed ? t('What uses this changed somewhere else.') : null,
    repair === 'accept' && reason === 'lines_gone'
      ? t('The saved lines are gone. Keep the whole file?')
      : t(RELINKS[repair], { place }),
    uses.length > 0
      ? t('This changes it for: {places}.', {
          places: new Intl.ListFormat(language).format(uses)
        })
      : t('Nothing else uses it.'),
    t('What it pointed to before is kept.')
  ]
    .filter(Boolean)
    .join(' ')
}

function withdrawalText({ copies, changed }, _row, { t }) {
  const text =
    copies === 1
      ? 'This ends 1 exact copy for good. Loops and pipelines that require it will pause. If you share this again, save a new copy.'
      : 'This ends {count} exact copies for good. Loops and pipelines that require one will pause. If you share this again, save new copies.'
  const question = t(text, { count: copies })
  return changed ? `${t('This changed somewhere else, as shown above.')} ${question}` : question
}

const QUESTIONS = {
  remove: removalText,
  withdraw: withdrawalText,
  leave: leavingText,
  move: moveText,
  relink: relinkText
}
const ANSWERS = { move: 'Move', relink: 'Update', withdraw: 'Keep to people' }
/** The user loses something by these, and can't get it back. */
const FINAL = ['remove', 'leave', 'withdraw']

export function rowQuestion(open, row, actions) {
  const { t, save, cancel } = actions
  const question = QUESTIONS[open.kind](open, row, actions)
  return element(
    'div',
    { class: 'actions', role: 'group', 'aria-label': question },
    element('p', { class: 'question' }, question),
    button(t(ANSWERS[open.kind] ?? 'Remove'), 'save', save, {
      class: FINAL.includes(open.kind) ? 'danger' : 'primary'
    }),
    button(t('Cancel'), 'cancel', cancel, { class: 'quiet' })
  )
}
