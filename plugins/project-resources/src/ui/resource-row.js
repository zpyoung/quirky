import { affectedWork, startedFrom } from './affected-work.js'
import { isOrigin, recordKind } from './capture-description.js'
import { isCopyable } from './exact-copy-description.js'
import { fileKind, isFile } from './file-description.js'
import {
  checkedNote,
  healthProblem,
  isOpenable,
  needsAttention,
  repairLabel
} from './health-description.js'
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

/** A paired device can't open what only the owning computer can reach. */
export const desktopHandoff = ({ source }, { t, canEdit }) =>
  canEdit || source.url || source.kind === 'snippet'
    ? null
    : element('p', { class: 'meta' }, t('Open this in Quirky on the computer that has it.'))

export function sourceState(row, actions) {
  const { t, stateOf } = actions
  const { health, movedTo } = stateOf(row)
  if (!health) {
    return null
  }
  const problem = healthProblem(health, t, movedTo)
  const note = checkedNote(health, row.entry.binding.sourceRevision, actions)
  return problem || note
    ? element(
        'p',
        { class: 'meta', 'data-state': health.state },
        problem ? element('span', {}, problem) : null,
        problem && note ? ' ' : null,
        note
      )
    : null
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
export const textOf = ({ source, excerpt }) => source.text ?? excerpt ?? null

function contentOf(row, actions) {
  const { t } = actions
  const { entry, membership } = row
  const { url, name: sourceName } = entry.source
  const { health } = actions.stateOf(row)
  const affected = health && needsAttention(health) ? affectedWork(row, actions) : null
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
    sourceState(row, actions),
    affected,
    desktopHandoff(entry, actions),
    text ? element('pre', { class: 'snippet' }, text) : null,
    membership?.note ? detail(t('Note for this collection'), membership.note) : null,
    sharedNote(entry, actions),
    ...(affected
      ? []
      : [otherCollections(row, actions), linkedPlaces(row, actions), startedFrom(row, actions)])
  )
}

function rowButtons(row, actions) {
  const { t, canEdit, canReorder, begin, copy, pin, share, linksOpen, toggleLinks } = actions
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
  const earlier =
    entry.binding.revision > 1
      ? quiet(
          'Earlier sources',
          'earlier',
          () => actions.toggleEarlier(entry),
          'What {name} pointed to before',
          { 'aria-expanded': String(actions.earlierOpen(entry)) }
        )
      : null
  const copies = isCopyable(entry)
    ? quiet(
        'Exact copies',
        'exact-copies',
        () => actions.toggleCopies(entry),
        'Exact copies of {name}',
        { 'aria-expanded': String(actions.copiesOpen(entry)) }
      )
    : null
  if (!canEdit) {
    return [...copying, links, earlier, copies]
  }
  return [
    ...(membership && canReorder ? orderButtons(row, actions, quiet) : []),
    ...repairButtons(row, actions),
    ...(isFile(entry) ? fileButtons(row, actions, quiet) : []),
    isOrigin(entry) ? openButton(row, actions, quiet, entry.source.kind === 'artifact') : null,
    ...copying,
    quiet('Pin', 'pin', () => pin(row), 'Pin {name}', {
      'aria-pressed': String(entry.pinnedAt !== null)
    }),
    entry.visibility === 'agents'
      ? quiet('Keep to people', 'share', () => share(row), 'Stop letting agents use {name}')
      : quiet('Let agents use this', 'share', () => share(row), 'Let agents use {name}'),
    membership
      ? quiet('Edit', 'place', () => begin(row, 'place'), 'Edit {name} in this collection')
      : quiet('Rename', 'rename', () => begin(row, 'rename'), 'Rename {name}'),
    links,
    earlier,
    copies &&
      quiet(
        'Save exact copy',
        'exact-copy',
        () => actions.saveCopy(row),
        'Save an exact copy of {name}'
      ),
    copies,
    quiet('Shared note', 'note', () => begin(row, 'note'), 'Shared note for {name}'),
    membership
      ? quiet('Remove', 'leave', () => begin(row, 'leave'), 'Remove {name} from this collection')
      : quiet('Remove', 'remove', () => begin(row, 'remove'), 'Remove {name}')
  ]
}

function repairButtons(row, { t, stateOf, repairSource }) {
  const { repairs, health } = stateOf(row)
  return repairs.map((repair) => {
    const label = t(repairLabel(repair, health, row.entry))
    return button(label, `repair-${repair}`, () => repairSource(row, repair), {
      class: 'quiet',
      'aria-label': `${label}: ${titleOf(row)}`
    })
  })
}

function fileButtons(row, actions, quiet) {
  const { t, stateOf, checkoutOf, chooseCheckout } = actions
  const known = stateOf(row)
  const { checkouts, health } = known
  const checkout =
    checkouts.length > 0
      ? element(
          'select',
          {
            'data-control': 'checkout',
            'aria-label': t('Checkout to use for {name}', { name: titleOf(row) }),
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
    checkout,
    !health || isOpenable(health)
      ? openButton(row, actions, quiet, row.entry.source.kind === 'external-item')
      : null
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
  item.append(...[links, actions.earlierOf(entry), actions.copiesOf(entry)].filter(Boolean))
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
