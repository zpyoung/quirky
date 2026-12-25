import { fillText } from './test-commands-view.js'

const MAX_COPIES = 20

// One copy of any length fits the instructions of an agent. More text than the longest one may not.
const LONG_CHARACTERS = 25_000

const COPY_LISTING_TEXT = {
  loading: 'copiesLoading',
  off: 'copiesOff',
  'too-old': 'copiesTooOld',
  'not-allowed': 'copiesNotAllowed',
  failed: 'copiesFailed',
  'other-computer': 'copiesOtherComputer'
}

const COPY_KINDS = {
  snippet: 'copiesSnippet',
  chat: 'copiesChat',
  artifact: 'copiesArtifact',
  record: 'copiesRecord'
}

const copyKey = ({ provider, id, revision, digest }) =>
  JSON.stringify([provider, id, revision, digest])

function copyPlaceText(t, { kind, workspace, uncommitted }) {
  if (COPY_KINDS[kind]) {
    return t[COPY_KINDS[kind]]
  }
  const files = { true: t.copiesFilesChanged, false: t.copiesFilesCommitted }
  return fillText(files[uncommitted] ?? t.copiesFiles, {
    place: workspace ?? t.copiesWorkspaceGone
  })
}

function copyOriginText({ t, language }, { origin, capturedAt }) {
  const { lines } = origin
  const time = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' })
  return [
    lines && fillText(lines.start === lines.end ? t.copiesLine : t.copiesLines, lines),
    copyPlaceText(t, origin),
    fillText(t.copiesCopied, { time: time.format(capturedAt) })
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Saved copies that are no longer offered come first, under the number that a card gives them. */
function copyRows(view, listing, saved) {
  const { t } = view
  if (listing.status === 'loading') {
    return []
  }
  const copies = listing.status === 'ready' ? listing.copies : []
  const offered = new Set(copies.map(copyKey))
  const isAnswered = ['ready', 'off', 'too-old', 'not-allowed'].includes(listing.status)
  return [
    ...saved.flatMap((ref, index) =>
      offered.has(copyKey(ref))
        ? []
        : [
            {
              ref,
              name: fillText(t.copiesNumbered, { number: index + 1 }),
              detail: isAnswered ? t.copiesUnavailable : ''
            }
          ]
    ),
    ...copies.map((copy) => ({
      ref: copy,
      name: copy.label,
      detail: copyOriginText(view, copy),
      characters: copy.characters
    }))
  ]
}

function copyCheckbox({ el }, { label, description, checked, disabled, name }, onChange) {
  const input = el('input', {
    type: 'checkbox',
    'aria-label': name,
    'aria-describedby': description,
    disabled: disabled || undefined
  })
  input.checked = checked
  input.addEventListener('change', () => onChange(input.checked))
  return el('label', { className: 'checkbox-label' }, [input, label])
}

let copyRowCount = 0

/** One checklist. Ticking changes only `chosen`, so nothing is redrawn under the person's focus. */
function copyChecklist(view, { listing, saved, chosen, busy, onSave, onRetry }) {
  const { el, t, language } = view
  const rows = copyRows(view, listing, saved)
  const total = el('p', { className: 'status-line', role: 'status' })
  const tooLong = el('p', { className: 'status-line', role: 'status' })
  const tooMany = el('p', { role: 'alert' })
  const save = el('button', {
    type: 'button',
    text: t.copiesSave,
    onClick: () => onSave([...chosen.values()])
  })
  const isChanged = () =>
    JSON.stringify([...chosen].toSorted()) !==
    JSON.stringify(saved.map((ref) => [copyKey(ref), ref]).toSorted())
  const update = () => {
    const characters = rows.reduce(
      (sum, row) => sum + (chosen.has(copyKey(row.ref)) ? (row.characters ?? 0) : 0),
      0
    )
    total.textContent =
      characters > 0
        ? fillText(t.copiesTotal, {
            characters: new Intl.NumberFormat(language).format(characters)
          })
        : ''
    tooLong.textContent = characters > LONG_CHARACTERS ? t.copiesTooLong : ''
    tooMany.textContent = chosen.size > MAX_COPIES ? t.copiesTooMany : ''
    save.disabled = busy || !isChanged() || chosen.size > MAX_COPIES
  }
  const items = rows.map(({ ref, name, detail }) => {
    const key = copyKey(ref)
    const { provider, id, revision, digest } = ref
    const description = `exact-copy-${++copyRowCount}`
    const required = el('div', { className: 'exact-copy-required' }, [
      copyCheckbox(
        view,
        {
          label: t.copiesRequired,
          name: `${t.copiesRequired}: ${name}`,
          description,
          checked: chosen.get(key)?.required ?? true,
          disabled: busy
        },
        (isRequired) => {
          chosen.set(key, { ...chosen.get(key), required: isRequired })
          update()
        }
      )
    ])
    required.hidden = !chosen.has(key)
    const pick = copyCheckbox(
      view,
      { label: name, description, checked: chosen.has(key), disabled: busy },
      (isChosen) => {
        if (isChosen) {
          const { checked } = required.querySelector('input')
          chosen.set(key, { provider, id, revision, digest, required: checked })
        } else {
          chosen.delete(key)
        }
        required.hidden = !isChosen
        update()
      }
    )
    return el('li', {}, [
      pick,
      el('p', { id: description, className: 'status-line', text: detail }),
      required
    ])
  })
  const text =
    t[COPY_LISTING_TEXT[listing.status]] ?? (listing.copies.length === 0 ? t.copiesNone : '')
  update()
  return [
    text ? el('p', { className: 'status-line', role: 'status', text }) : null,
    listing.status === 'failed'
      ? el('button', { type: 'button', text: t.copiesRetry, onClick: onRetry })
      : null,
    items.length > 0 ? el('ul', { className: 'exact-copies-list' }, items) : null,
    total,
    tooLong,
    tooMany,
    items.length > 0 ? el('div', { className: 'row-actions' }, [save]) : null
  ]
}

/**
 * Keeps what the project offers and what is ticked but not saved yet, because the panel builds its
 * page again on every change.
 */
export function createStageCopies({ el, t, language, read }) {
  const view = { el, t, language }
  const drafts = new Map()
  let answered = { project: null, listing: null }
  let version = 0
  let shown = []
  let returnTo = null

  const redraw = () => {
    shown = shown.filter(({ node }) => node.isConnected)
    for (const { draw } of shown) {
      draw()
    }
  }

  /** Asks what the project offers now, and redraws only when that changed. */
  async function load(project) {
    const current = ++version
    const answer = await read(project).catch(() => null)
    const next = { project, listing: answer?.status ? answer : { status: 'failed' } }
    if (current === version && JSON.stringify(next) !== JSON.stringify(answered)) {
      answered = next
      redraw()
    }
  }

  return {
    load,
    /** The checklist of one side of a stage. `place` names that side in the project. */
    render({ project, place: placeInProject, label, saved, busy, onSave }) {
      const place = JSON.stringify([project, placeInProject])
      const savedText = JSON.stringify(saved)
      // Ticks started from other saved copies would undo what someone saved since.
      if (drafts.get(place)?.savedText !== savedText) {
        drafts.set(place, {
          savedText,
          chosen: new Map(saved.map((ref) => [copyKey(ref), ref]))
        })
      }
      const { chosen } = drafts.get(place)
      const body = el('div', { className: 'exact-copies-body' })
      const node = el(
        'div',
        {
          role: 'group',
          className: 'exact-copies',
          tabindex: '-1',
          'aria-label': `${label}: ${t.copiesLabel}`
        },
        [el('span', { text: t.copiesLabel }), body]
      )
      const draw = () => {
        const listing = answered.project === project ? answered.listing : { status: 'loading' }
        const isElsewhere = listing.status === 'other-computer'
        const list = copyChecklist(view, {
          listing,
          saved: isElsewhere ? [] : saved,
          chosen,
          busy,
          onSave: (resources) => {
            returnTo = place
            onSave(resources)
          },
          onRetry: () => {
            node.focus()
            void load(project)
          }
        })
        body.replaceChildren(...list.filter(Boolean))
      }
      draw()
      shown.push({ node, draw })
      if (returnTo === place && !busy) {
        returnTo = null
        queueMicrotask(() => {
          if (document.hasFocus() && document.activeElement === document.body) {
            node.focus()
          }
        })
      }
      return node
    }
  }
}
