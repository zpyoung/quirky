import { isOrigin, recordKind } from './capture-description.js'
import { fileKind, fileProblem, isFile, repairLabel } from './file-description.js'
import { button, element } from './panel-element.js'
import { routeTo } from '../resource-route'
import { titleOf } from './resource-name.js'
import { isForm } from './row-changes.js'
import { dragToReorder } from './row-drag.js'
import { rowForm, rowQuestion } from './row-prompts.js'

const KINDS = {
  link: 'Link',
  live: 'Live resource',
  snippet: 'Text snippet',
  chat: 'Part of a chat',
  artifact: 'Artifact'
}

export function kindOf(entry, t) {
  const { source } = entry
  if (isFile(entry)) {
    return t(fileKind(entry))
  }
  if (source.kind === 'tracker') {
    return t({ issue: 'Issue', pr: 'Pull request', mr: 'Merge request' }[source.itemType])
  }
  if (source.kind === 'record') {
    return t(recordKind(source.recordType))
  }
  return t(KINDS[source.kind])
}

function fileState(row, { t, stateOf }) {
  const known = isFile(row.entry) ? stateOf(row) : null
  const problem = known && fileProblem(known)
  return problem ? element('p', { class: 'meta', 'data-state': known.state }, t(problem)) : null
}

const detail = (name, text) =>
  text ? element('p', { class: 'detail' }, element('span', {}, name), ' ', text) : null

function sharedNote({ guidance }, { t, language }) {
  if (!guidance) {
    return null
  }
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(guidance.editedAt)
  return element(
    'div',
    { class: 'note', role: 'group', 'aria-label': t('Shared note') },
    detail(t('Shared note'), guidance.description),
    detail(t('Assumes'), guidance.assumption),
    detail(t('Describes version'), guidance.sourceRevision),
    element('p', { class: 'meta' }, t('Shared note edited in the desktop app on {date}', { date }))
  )
}

function otherCollections({ membership, placements }, { t, showCollection }) {
  const others = placements.filter(({ membershipId }) => membershipId !== membership?.id)
  if (others.length === 0) {
    return null
  }
  return element(
    'p',
    { class: 'meta' },
    element('span', {}, t(membership ? 'Also in' : 'In')),
    ...others.flatMap(({ collectionId, collectionName }) => [
      ' ',
      button(collectionName, `collection-${collectionId}`, () => showCollection(collectionId), {
        class: 'quiet'
      })
    ])
  )
}

function linkedPlaces({ associations }, { t, language }) {
  return associations.length > 0
    ? element(
        'p',
        { class: 'meta', 'data-links': '' },
        t('Linked to {places}', {
          places: new Intl.ListFormat(language).format(associations.map(({ name }) => name))
        })
      )
    : null
}

/** The text of a snippet, or what the user kept of a source. */
const textOf = ({ source, excerpt }) => source.text ?? excerpt ?? null

function contentOf(row, actions) {
  const { t } = actions
  const { entry, membership } = row
  const { url, name: sourceName } = entry.source
  const text = textOf(entry)
  const title = titleOf(row)
  const facts = [
    entry.pinnedAt === null ? null : t('Pinned'),
    kindOf(entry, t),
    entry.provenance?.capturedFrom === 'terminal' ? t('Terminal output') : null,
    entry.visibility === 'agents' ? t('Agents can use this') : null,
    membership?.label && entry.user.label ? entry.user.label : null,
    title === sourceName ? null : sourceName
  ]
  return element(
    'div',
    { class: 'about' },
    url ? element('a', { href: url }, title) : element('strong', {}, title),
    membership ? element('p', { class: 'purpose' }, membership.purpose) : null,
    element('p', { class: 'meta' }, facts.filter(Boolean).join(' · ')),
    fileState(row, actions),
    text ? element('pre', { class: 'snippet' }, text) : null,
    membership?.note ? detail(t('Note for this collection'), membership.note) : null,
    sharedNote(entry, actions),
    otherCollections(row, actions),
    linkedPlaces(row, actions)
  )
}

function rowButtons(row, actions) {
  const { t, canEdit, canReorder, begin, copy, pin, keepToPeople, linksOpen, toggleLinks } = actions
  const { entry, membership } = row
  const name = titleOf(row)
  const quiet = (label, control, click, describe, more = {}) =>
    button(t(label), control, click, {
      class: 'quiet',
      'aria-label': t(describe, { name }),
      ...more
    })
  const { url } = entry.source
  const text = textOf(entry)
  const copying = [
    url ? quiet('Copy link', 'copy', () => copy(url), 'Copy link to {name}') : null,
    text ? quiet('Copy text', 'copy', () => copy(text), 'Copy text of {name}') : null,
    quiet(
      'Copy Quirky link',
      'route',
      () => copy(routeTo((membership ?? entry).id)),
      'Copy Quirky link to {name}'
    )
  ]
  const subject = { kind: 'resource', id: entry.id }
  const links = quiet(
    'Linked work',
    'linked',
    () => toggleLinks(subject),
    'What {name} is linked to',
    { 'aria-expanded': String(linksOpen(subject)) }
  )
  if (!canEdit) {
    return [...copying, links]
  }
  return [
    ...(membership && canReorder ? orderButtons(row, actions, quiet) : []),
    ...(isFile(entry) ? fileButtons(row, actions, quiet) : []),
    isOrigin(entry) ? openButton(row, actions, quiet, entry.source.kind === 'artifact') : null,
    ...copying,
    quiet('Pin', 'pin', () => pin(row), 'Pin {name}', {
      'aria-pressed': String(entry.pinnedAt !== null)
    }),
    entry.visibility === 'agents'
      ? quiet('Keep to people', 'share', () => keepToPeople(row), 'Stop letting agents use {name}')
      : null,
    membership
      ? quiet('Edit', 'place', () => begin(row, 'place'), 'Edit {name} in this collection')
      : quiet('Rename', 'rename', () => begin(row, 'rename'), 'Rename {name}'),
    links,
    quiet('Shared note', 'note', () => begin(row, 'note'), 'Shared note for {name}'),
    membership
      ? quiet('Remove', 'leave', () => begin(row, 'leave'), 'Remove {name} from this collection')
      : quiet('Remove', 'remove', () => begin(row, 'remove'), 'Remove {name}')
  ]
}

function fileButtons(row, actions, quiet) {
  const { t, stateOf, checkoutOf, chooseCheckout, repairFile } = actions
  const known = stateOf(row)
  const repair = known && repairLabel(known)
  const checkouts = known?.checkouts ?? []
  // The current lines of a changed file can still be opened. Nothing else can until it is fixed.
  const opens =
    !known || ['available', 'ambiguous'].includes(known.state) || known.repair === 'accept'
  const checkout =
    checkouts.length > 0
      ? element(
          'select',
          {
            'data-control': 'checkout',
            'aria-label': t('Checkout to open {name} from', { name: titleOf(row) }),
            change: ({ target }) => chooseCheckout(known, target.value)
          },
          ...checkouts.map(({ workspaceKey, name }) =>
            element('option', { value: workspaceKey }, name)
          )
        )
      : null
  if (checkout) {
    checkout.value = checkoutOf(known)
  }
  return [
    repair
      ? button(t(repair), 'repair', () => repairFile(row), {
          class: 'quiet',
          'aria-label': `${t(repair)}: ${titleOf(row)}`
        })
      : null,
    checkout,
    opens ? openButton(row, actions, quiet, row.entry.source.kind === 'external-item') : null
  ]
}

const openButton = (row, { openSource }, quiet, inFinder) =>
  quiet(
    inFinder ? 'Show in Finder' : 'Open',
    'open',
    () => openSource(row),
    inFinder ? 'Show {name} in Finder' : 'Open {name}'
  )

/** The same moves as dragging, for a keyboard or a screen reader. */
function orderButtons(row, { neighbors, move, moveDown }, quiet) {
  const { first, last, beforePrevious } = neighbors(row)
  return [
    quiet('Move up', 'up', () => move(row, beforePrevious, 'up'), 'Move {name} up', {
      disabled: first ? '' : null
    }),
    quiet('Move down', 'down', () => moveDown(row), 'Move {name} down', {
      disabled: last ? '' : null
    })
  ]
}

/** `open` is the row's edit or question in progress, if it has one. */
export function resourceRow(row, open, actions) {
  const { entry, membership } = row
  const item = element('li', { 'data-resource': entry.id })
  if (open?.kind === 'rename') {
    item.append(rowForm(open, row, actions))
    return item
  }
  const line = element('div', { class: 'row' }, contentOf(row, actions))
  item.append(line)
  const links = actions.linksOf({ kind: 'resource', id: entry.id })
  if (open) {
    item.append(isForm(open.kind) ? rowForm(open, row, actions) : rowQuestion(open, row, actions))
  }
  if (links) {
    item.append(links)
  }
  if (open) {
    return item
  }
  if (membership && actions.canReorder) {
    const grip = element('span', { class: 'grip', 'aria-hidden': 'true' }, '⠿')
    dragToReorder(grip, item, (over, before) => actions.drop(row, over, before))
    line.prepend(grip)
  }
  line.append(element('div', { class: 'actions' }, ...rowButtons(row, actions)))
  return item
}
