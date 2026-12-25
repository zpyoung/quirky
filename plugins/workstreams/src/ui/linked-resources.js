import { invoke } from '@quirky/plugin-sdk/panel'

const TYPING_PAUSE_MS = 200
const KINDS = {
  link: 'webLink',
  'project-path': 'file',
  'workspace-path': 'file',
  'external-item': 'file'
}
/** Only what someone may have to act on. */
const SOURCE_STATES = {
  changed: 'sourceChanged',
  missing: 'sourceMissing',
  superseded: 'sourceSuperseded',
  inaccessible: 'sourceInaccessible'
}
const REFUSALS = {
  revision_conflict: 'changed',
  not_found: 'gone',
  already_removed: 'gone',
  target_closed: 'closed',
  credentials_refused: 'credentials',
  too_many_links: 'full',
  unavailable: 'unavailable',
  unreachable: 'unreachable'
}

/**
 * The Resources section of one workstream. It redraws only itself, so a slow or missing Project
 * Resources never holds up the rest of the page.
 */
export function createLinkedResources(t, el) {
  const node = el('section', { className: 'ws-resources', 'aria-label': t.title })
  /** `{projectKey, workstreamId, page, code, loading, confirming, busy, message, problem}`. */
  let shown = null
  /** What the user was linking to each workstream, so that looking at another one keeps it. */
  const forms = new Map()
  let controls = new Map()
  let pause

  const formKey = () => JSON.stringify([shown.projectKey, shown.workstreamId])
  const form = () => forms.get(formKey())
  const refusal = (code) => t[REFUSALS[code]] ?? t.failed
  const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_token, key) => values[key])
  const kindOf = ({ kind, sourceKind }) =>
    t[kind === 'collection' ? kind : (KINDS[sourceKind] ?? sourceKind)] ?? t.record

  /** `name` stays the same between redraws, so focus can return to it. */
  function control(name, tag, attributes, children) {
    const made = el(tag, attributes, children)
    controls.set(name, made)
    return made
  }
  const button = (name, text, onClick, more = {}) =>
    control(name, 'button', {
      type: 'button',
      text,
      onClick,
      ...(shown.busy ? { disabled: '' } : {}),
      ...more
    })

  function draw() {
    const active = document.activeElement
    const [held] = [...controls].find(([, made]) => made === active) ?? []
    const { selectionStart, selectionEnd } = active ?? {}
    controls = new Map()
    node.replaceChildren(...sections().filter(Boolean))
    if (!held) {
      return
    }
    const next = controls.get(held) ?? controls.get('add')
    next?.focus({ preventScroll: true })
    if (typeof selectionStart === 'number' && next?.setSelectionRange) {
      next.setSelectionRange(selectionStart, selectionEnd)
    }
  }

  function sections() {
    const { page, code, message, problem } = shown
    const heading = el('h2', { text: t.title })
    const said = message
      ? el('p', { role: problem ? 'alert' : 'status', className: 'ws-meta', text: message })
      : null
    if (!page) {
      return [
        heading,
        el('p', { className: 'ws-meta', text: code ? refusal(code) : t.loading }),
        code ? button('retry', t.retry, () => void load()) : null
      ]
    }
    return [
      heading,
      group('linked', t.linked, t.noneLinked),
      page.nextCursor ? button('more', t.more, () => void load({ append: true })) : null,
      page.canLink && !form() ? button('add', t.add, begin) : null,
      page.canLink && form() ? linkForm(form()) : null,
      said,
      group('observed', t.observed, t.noneObserved),
      group('verified', t.verified, t.noneVerified)
    ]
  }

  function group(basis, name, nothing) {
    const items = shown.page.items.filter((item) => item.basis === basis)
    return el('div', { className: 'ws-resource-group', role: 'group', 'aria-label': name }, [
      el('h3', { text: name }),
      items.length
        ? el('ul', { className: 'ws-members' }, items.map(linkRow))
        : el('p', { className: 'ws-meta', text: nothing })
    ])
  }

  function linkRow(item) {
    const { id, basis, subject, purpose, note, health } = item
    const { name } = subject
    const size = subject.size === undefined ? '' : ` (${subject.size})`
    const removable = shown.page.canEdit && basis === 'linked'
    return el('li', { className: 'ws-member', 'data-link': id }, [
      el('div', { className: 'ws-row' }, [
        el('strong', { text: name }),
        removable && shown.confirming?.id !== id
          ? button(`unlink-${id}`, t.unlink, () => confirm(item), {
              'aria-label': fill(t.unlinkNamed, { name })
            })
          : null
      ]),
      el('p', { className: 'ws-meta', text: `${kindOf(subject)}${size}` }),
      el('p', { text: purpose }),
      note ? el('p', { className: 'ws-meta', text: note }) : null,
      health && SOURCE_STATES[health.state] && health.reason !== 'remote'
        ? el('p', { className: 'ws-meta', text: t[SOURCE_STATES[health.state]] })
        : null,
      shown.confirming?.id === id
        ? el('div', { className: 'ws-row', role: 'group', 'aria-label': t.unlink }, [
            el('p', { text: fill(t.confirm, { name }) }),
            button('confirm', t.unlink, () => void unlink()),
            button('keep', t.cancel, () => {
              shown.confirming = null
              draw()
              controls.get(`unlink-${id}`)?.focus()
            })
          ])
        : null
    ])
  }

  function linkForm(open) {
    const typed = (key, tag, label, attributes = {}) => {
      const input = control(key, tag, {
        className: tag === 'textarea' ? 'ws-textarea' : 'ws-input',
        'aria-label': label,
        placeholder: label,
        ...attributes,
        onInput: (event) => {
          open[key] = event.target.value
          if (key === 'query') {
            clearTimeout(pause)
            pause = setTimeout(() => void findCandidates(open), TYPING_PAUSE_MS)
          }
        },
        onKeydown: (event) => {
          if (event.isComposing) {
            return
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            cancel()
          } else if (event.key === 'Enter' && key === 'purpose') {
            event.preventDefault()
            void link()
          }
        }
      })
      input.value = open[key]
      return input
    }
    const choice = control('choice', 'select', {
      'aria-label': t.choose,
      onChange: (event) => {
        open.choice = event.target.value
      }
    })
    const hint = el('p', { className: 'ws-meta' })
    controls.set('hint', hint)
    fillChoices(open, choice, hint)
    return el('div', { className: 'ws-resource-form', role: 'group', 'aria-label': t.add }, [
      typed('query', 'input', t.search, { type: 'search', maxlength: 200 }),
      choice,
      hint,
      typed('purpose', 'input', t.purpose, { maxlength: 300 }),
      typed('note', 'textarea', t.note, { maxlength: 2000, rows: 2 }),
      el('div', { className: 'ws-row' }, [
        button('link', t.link, () => void link(), { className: 'ws-restart' }),
        button('cancel', t.cancel, cancel)
      ])
    ])
  }

  /** Changes only the list, because the user can be typing in another field. */
  function fillChoices(open, choice, hint) {
    const { items, total } = open.candidates ?? { items: [], total: 0 }
    choice.replaceChildren(
      el('option', { value: '', text: t.choose }),
      ...items.map((item) =>
        el('option', {
          value: JSON.stringify([item.kind, item.id]),
          text: `${item.name} · ${kindOf(item)}`
        })
      )
    )
    choice.value = open.choice
    hint.textContent = !open.candidates
      ? t.loading
      : total === 0
        ? t.noMatches
        : total > items.length
          ? fill(t.moreMatches, { count: total - items.length })
          : ''
  }

  function begin() {
    forms.set(formKey(), {
      query: '',
      choice: '',
      purpose: '',
      note: '',
      candidates: null,
      searches: 0,
      operation: null
    })
    shown.message = null
    draw()
    controls.get('query')?.focus()
    void findCandidates(form())
  }

  function cancel() {
    if (shown.busy) {
      return
    }
    forms.delete(formKey())
    draw()
    controls.get('add')?.focus()
  }

  async function findCandidates(open) {
    const at = shown
    const turn = ++open.searches
    const reply = await invoke('panel.read', {
      projectKey: at.projectKey,
      view: 'resource-candidates',
      workstreamId: at.workstreamId,
      query: open.query
    }).catch(() => ({ code: 'unreachable' }))
    if (turn !== open.searches) {
      return
    }
    if (reply.ok) {
      const { items } = reply.value
      open.candidates = reply.value
      if (!items.some((item) => JSON.stringify([item.kind, item.id]) === open.choice)) {
        open.choice = ''
      }
    }
    if (shown !== at || form() !== open) {
      return
    }
    if (reply.ok) {
      fillChoices(open, controls.get('choice'), controls.get('hint'))
    } else {
      say(refusal(reply.code), true)
    }
  }

  function say(message, problem = false) {
    Object.assign(shown, { message, problem })
    draw()
  }

  /** Null when the user has moved on to another workstream. */
  async function act(action, payload) {
    const at = shown
    at.busy = true
    at.message = null
    draw()
    const reply = await invoke('panel.action', {
      projectKey: at.projectKey,
      action,
      payload: { workstreamId: at.workstreamId, ...payload }
    }).catch(() => ({ ok: false, code: 'unreachable' }))
    at.busy = false
    return shown === at ? reply : null
  }

  async function link() {
    const open = form()
    if (shown.busy || !open) {
      return
    }
    const missing = [
      [!open.choice, 'choice', t.needsChoice],
      [!open.purpose.trim(), 'purpose', t.needsPurpose]
    ].find(([fails]) => fails)
    if (missing) {
      say(missing[2], true)
      controls.get(missing[1])?.focus()
      return
    }
    const [kind, id] = JSON.parse(open.choice)
    const input = {
      subject: { kind, id },
      purpose: open.purpose.trim(),
      note: open.note.trim() || null
    }
    const request = JSON.stringify(input)
    // A retry after a lost reply keeps its ID, so it can't link twice.
    if (open.operation?.request !== request) {
      open.operation = { request, id: crypto.randomUUID() }
    }
    const at = shown
    const key = formKey()
    const reply = await act('resource.link', { operationId: open.operation.id, ...input })
    if (!reply?.ok) {
      if (reply) {
        say(refusal(reply.code), true)
      }
      return
    }
    forms.delete(key)
    await load()
    if (shown === at) {
      say(reply.value.status === 'exists' ? t.exists : t.done)
      controls.get('add')?.focus()
    }
  }

  function confirm({ id, revision }) {
    Object.assign(shown, {
      message: null,
      confirming: { id, revision, operationId: crypto.randomUUID() }
    })
    draw()
    controls.get('confirm')?.focus()
  }

  async function unlink() {
    const at = shown
    const { id, revision, operationId } = at.confirming
    const reply = await act('resource.unlink', { id, expectedRevision: revision, operationId })
    if (!reply) {
      return
    }
    if (reply.code === 'unreachable') {
      say(refusal(reply.code), true)
      return
    }
    at.confirming = null
    await load()
    if (shown === at) {
      say(reply.ok ? t.removed : refusal(reply.code), !reply.ok && reply.code !== 'not_found')
      controls.get('add')?.focus()
    }
  }

  async function load({ append = false } = {}) {
    const at = shown
    const turn = Symbol('load')
    at.loading = turn
    if (!at.page) {
      at.code = null
      draw()
    }
    const cursor = append ? at.page?.nextCursor : null
    const reply = await invoke('panel.read', {
      projectKey: at.projectKey,
      view: 'resources',
      workstreamId: at.workstreamId,
      ...(cursor ? { cursor } : {})
    }).catch(() => ({ ok: false, code: 'unreachable' }))
    if (shown !== at || at.loading !== turn) {
      return
    }
    at.loading = null
    if (reply.ok) {
      const { value, canEdit, canLink } = reply
      const items = append ? [...at.page.items, ...value.items] : value.items
      Object.assign(at, { page: { ...value, items, canEdit, canLink }, code: null })
    } else {
      // A lost grant looks like a lost connection, so nothing read earlier stays on screen.
      Object.assign(at, { page: null, code: reply.code, confirming: null })
    }
    draw()
  }

  return {
    /** The section for this workstream. Asking for the same one again keeps what it shows. */
    show(projectKey, workstreamId) {
      if (shown?.projectKey !== projectKey || shown.workstreamId !== workstreamId) {
        shown = { projectKey, workstreamId, page: null, code: null, message: null }
        void load()
      }
      return node
    },
    refresh() {
      if (shown && !shown.loading && !shown.busy) {
        void load()
      }
    },
    contains: (part) => node.contains(part)
  }
}
