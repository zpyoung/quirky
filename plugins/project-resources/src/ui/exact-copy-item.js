import { copyFacts, copyProblem, leftOut, openedFor } from './exact-copy-description.js'
import { button, element } from './panel-element.js'

/** The text of a withdrawn copy is still there for the person who saved it. */
const hasText = ({ state }) => ['kept', 'withdrawn'].includes(state)

const meta = (text) => (text ? element('p', { class: 'meta' }, text) : null)

const PARTS_KEPT = {
  start: 'Only the start of what was selected.',
  unknown: 'This may be only the start of what was selected.'
}

function omittedText({ source }, view) {
  const { count, reasons } = leftOut(source?.coverage?.omitted ?? {}, view)
  if (count === 0) {
    return PARTS_KEPT[source?.keptText] ? view.t(PARTS_KEPT[source.keptText]) : null
  }
  return view.t(
    count === 1 ? 'Copied without 1 file: {reasons}' : 'Copied without {count} files: {reasons}',
    { count, reasons }
  )
}

/** Every snippet without a label has this one name, so it can be translated. */
const nameOf = ({ label }, t) => (label === 'Text snippet' ? t(label) : label)

const DESCRIPTIONS = {
  show: 'Show the exact copy of {name} from {date}',
  hide: 'Hide the exact copy of {name} from {date}',
  take: 'Copy the exact copy of {name} from {date}',
  details: 'Details of the exact copy of {name} from {date}',
  delete: 'Delete the exact copy of {name} from {date}',
  text: 'Text of the exact copy of {name} from {date}'
}

/** Copies of one resource have the same name, so each control also says when its copy was made. */
function described(what, copy, { t, language }) {
  const time = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'medium' })
  return t(DESCRIPTIONS[what], { name: nameOf(copy, t), date: time.format(copy.capturedAt) })
}

function copyButtons(copy, view) {
  const { t, shown, detailed, hide, show, take, detail, askToDelete } = view
  const { id } = copy
  const quiet = (what, text, control, click, more = {}) =>
    button(t(text), `${control}-${id}`, click, {
      class: 'quiet',
      'aria-label': described(what, copy, view),
      ...more
    })
  return [
    ...(hasText(copy)
      ? [
          shown?.id === id
            ? quiet('hide', 'Hide text', 'copy-show', hide)
            : quiet('show', 'Show text', 'copy-show', () => show(id)),
          quiet('take', 'Copy text', 'copy-take', () => take(id))
        ]
      : []),
    quiet('details', 'Details', 'copy-details', () => detail(id), {
      'aria-expanded': String(detailed === id)
    }),
    ...(hasText(copy) ? [quiet('delete', 'Delete copy', 'copy-delete', () => askToDelete(id))] : [])
  ]
}

const details = ({ source, digest, contentDigest }, { t }) =>
  element(
    'dl',
    {},
    ...[
      ['Commit', source.headCommit],
      ['Digest given to loops and pipelines', digest],
      ['SHA-256 of the text', contentDigest]
    ]
      .filter(([, value]) => value)
      .flatMap(([name, value]) => [
        element('dt', {}, t(name)),
        element('dd', {}, element('code', {}, value))
      ])
  )

const textOf = (copy, view) =>
  element(
    'pre',
    {
      class: 'snippet',
      role: 'region',
      tabindex: '0',
      'data-control': `copy-text-${copy.id}`,
      'aria-label': described('text', copy, view)
    },
    view.shown.text
  )

/** One exact copy. A paired device gets it without an ID, so there is nothing to press. */
export function copyItem(copy, view) {
  const { t, shown, detailed } = view
  const { id = null, state } = copy
  const problem = copyProblem(copy)
  return element(
    'li',
    { 'data-copy': id, 'data-state': state },
    element(
      'div',
      { class: 'row' },
      element(
        'div',
        { class: 'about' },
        element('strong', {}, nameOf(copy, t)),
        meta(copyFacts(copy, view).join(' · ')),
        meta(omittedText(copy, view)),
        meta(problem && t(problem)),
        meta(copy.hasResource === false ? t('Its resource was removed.') : null),
        meta(openedFor(copy, view))
      ),
      id && element('div', { class: 'actions' }, ...copyButtons(copy, view))
    ),
    id && detailed === id ? details(copy, view) : null,
    id && shown?.id === id ? textOf(copy, view) : null
  )
}

/** A question with its answers. Escape backs out of it, as Cancel does. */
export function copyQuestion(text, { t, cancel }, ...answers) {
  return element(
    'div',
    {
      class: 'actions',
      role: 'group',
      'aria-label': text,
      keydown: (event) => {
        if (event.key === 'Escape' && !event.isComposing) {
          event.preventDefault()
          cancel()
        }
      }
    },
    element('p', { class: 'question' }, text),
    ...answers,
    button(t('Cancel'), 'copy-cancel', cancel, { class: 'quiet' })
  )
}
