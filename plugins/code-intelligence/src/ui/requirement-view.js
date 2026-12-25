import { element } from './panel-element.js'
import { createProofBlock } from './requirement-proof.js'
import { createRunsBlock } from './requirement-runs.js'
import {
  eventText,
  linkName,
  linkWords,
  noticeTexts,
  objectiveText,
  placeText,
  rejectedRuleText,
  requirementWords,
  rowName,
  rowWords,
  ruleTexts,
  scenarioName,
  statusWords
} from './requirement-wording.js'

/** What the plugin takes from a person in one rationale or reason. */
const MAX_WORDS = 1000

const line = (text) => element('span', { class: 'about' }, text)

/** Whether a decision could still make this a confirmed link. The plugin checks it again. */
const canConfirm = ({ status, reason, alternatives, choice }) =>
  status === 'proposed' ||
  status === 'rejected' ||
  (reason === 'several_candidates' && alternatives.length > 1 && choice === null)

/** Confirmed gaps of an obligation that nothing closed yet, each once, also when they are out of date. */
const openGaps = (links) => [
  ...new Map(
    links
      .filter(
        ({ kind, status, decidedOn, closedBy }) =>
          kind === 'missing' && decidedOn && status !== 'rejected' && !closedBy
      )
      .map((gap) => [gap.linkId, gap])
  ).values()
]

/**
 * The approved requirements as one list that opens in place, so it reads the same on a phone. What
 * can be pressed or typed in has a key, and the keyboard finds it again after the list was replaced.
 */
export function createRequirementView(root, { t, language, act }) {
  const [objective, filter] = root.querySelectorAll('select')
  const hints = root.querySelector('.hints')
  const list = root.querySelector('.obligations')
  const more = root.querySelector('.more')
  let model = null

  function button(text, key, click, { label = null, ...attributes } = {}) {
    const node = element(
      'button',
      { type: 'button', class: 'quiet', 'aria-label': label, ...attributes, click },
      text
    )
    node.dataset.key = key
    return node
  }

  const proofOf = createProofBlock({ t, language, button, act })
  const runsOf = createRunsBlock({ t, button, act })

  function field(label, key, control) {
    control.dataset.key = key
    return element('label', {}, element('span', {}, label), control)
  }

  function form(key, { submit, cancel }, text, ...parts) {
    const send = element('button', { type: 'submit' }, text)
    send.dataset.key = `send:${key}`
    return element(
      'form',
      {
        'aria-label': text,
        submit: (event) => {
          event.preventDefault()
          submit()
        }
      },
      ...parts,
      element('div', { class: 'actions' }, send, button(t('Cancel'), `cancel:${key}`, cancel))
    )
  }

  /** A field that remembers what was typed, because the list around it can be drawn again. */
  function words(values, name) {
    const node = element('textarea', {
      rows: '3',
      maxlength: String(MAX_WORDS),
      input: () => (values[name] = node.value)
    })
    node.value = values[name]
    return node
  }

  function choose(values, name, options) {
    const node = element(
      'select',
      { change: () => (values[name] = node.value) },
      ...options.map(([value, text]) => element('option', { value }, text))
    )
    node.value = values[name]
    return node
  }

  function linkForm(row) {
    const { values, code } = model.form
    const gaps = openGaps(row.links)
    return form(
      row.id,
      { submit: () => act.suggest(row), cancel: act.cancel },
      t('Suggest link'),
      element('p', {}, t('Selected code: {name}', { name: code.name })),
      field(t('Why this code does it'), `words:${row.id}`, words(values, 'rationale')),
      field(
        t('How sure you are'),
        `confidence:${row.id}`,
        choose(values, 'confidence', [
          ['low', t('Low confidence')],
          ['medium', t('Medium confidence')],
          ['high', t('High confidence')]
        ])
      ),
      gaps.length > 0
        ? field(
            t('Closes a gap'),
            `gap:${row.id}`,
            choose(values, 'replaces', [
              ['', t('No')],
              ...gaps.map((gap) => [gap.linkId, linkName(gap, t)])
            ])
          )
        : null
    )
  }

  function rejectForm(row, link) {
    const consequence = rejectedRuleText(link, language, t)
    return form(
      link.mappingId,
      { submit: () => act.reject(row, link), cancel: act.cancel },
      t('Reject link'),
      consequence ? element('p', {}, consequence) : null,
      field(
        t('Why it is wrong (optional)'),
        `words:${link.mappingId}`,
        words(model.form.values, 'reason')
      )
    )
  }

  function placeButtons({ mappingId }, one, at) {
    if (!one.now) {
      return []
    }
    const place = placeText({ ...one, ...one.now })
    const source = `source:${mappingId}:${at}`
    return [
      button(t('Show source'), source, () => act.showSource(one.now, source), {
        label: t('Show source: {place}', { place })
      }),
      button(t('Show path'), `path:${mappingId}:${at}`, () => act.showPath(one.now), {
        label: t('Show path: {place}', { place })
      })
    ]
  }

  /** Nothing is chosen in advance, since the plugin can't tell which place is meant. */
  function choices(link) {
    const { mappingId, alternatives } = link
    return element(
      'fieldset',
      {},
      element('legend', {}, t('Which place is meant?')),
      ...alternatives.map((one, at) => {
        const radio = element('input', {
          type: 'radio',
          name: `choice-${mappingId}`,
          value: String(at),
          change: () => model.choices.set(mappingId, at)
        })
        radio.checked = model.choices.get(mappingId) === at
        radio.disabled = one.now === null
        radio.dataset.key = `choice:${mappingId}:${at}`
        const place = one.now ? placeText(one) : `${placeText(one)} · ${t('Not in this index')}`
        return element(
          'div',
          { class: 'choice' },
          element('label', {}, radio, element('span', {}, place)),
          ...placeButtons(link, one, at)
        )
      })
    )
  }

  function history(link) {
    const versions = model.histories.get(link.linkId)
    if (!versions) {
      return null
    }
    const events = versions
      .flatMap((version) => version.events.map((event) => ({ ...event, version })))
      .sort((a, b) => b.at - a.at)
    const omitted = versions.reduce((sum, { eventsOmitted }) => sum + eventsOmitted, 0)
    return element(
      'ul',
      { class: 'history', 'aria-label': t('History') },
      ...events.map((event) =>
        element(
          'li',
          {},
          [
            eventText(event, language, t),
            t('Revision {revision}', { revision: event.version.approvalRevision }),
            event.reason
          ]
            .filter(Boolean)
            .join(' · ')
        )
      ),
      omitted > 0
        ? element('li', {}, t('More of this was left out: {count}', { count: omitted }))
        : null
    )
  }

  function linkItem(row, link) {
    const { mappingId, linkId, alternatives, choice } = link
    const name = linkName(link, t)
    const confirmable = model.canDecide && canConfirm(link)
    const several = confirmable && alternatives.length > 1
    const at = alternatives.length === 1 ? 0 : choice
    const isRejecting = model.form?.mappingId === mappingId
    const shown = model.histories.has(linkId)
    const node = element(
      'li',
      {},
      element('span', { class: 'name' }, name),
      line(linkWords(link, t).join(' · ')),
      ...noticeTexts(link, t).map(line),
      ...ruleTexts(link, t).map(line),
      element('p', {}, link.rationale),
      link.rejectionReason
        ? element('p', {}, t('Rejected because: {reason}', { reason: link.rejectionReason }))
        : null,
      line(eventText({ kind: 'proposed', actor: link.proposer, at: link.createdAt }, language, t)),
      link.decidedOn
        ? line(
            eventText(
              {
                kind: link.status === 'rejected' ? 'rejected' : 'confirmed',
                actor: link.decidedOn,
                at: link.decidedAt
              },
              language,
              t
            )
          )
        : null,
      several ? choices(link) : null,
      confirmable && link.expects
        ? element(
            'p',
            {},
            t(
              'Confirm this only if the scenario really means it. One operation ID has to stand for one piece of work in a run, and each successful call really does the work. One that returns early because the work was already done would be counted as a duplicate.'
            )
          )
        : null,
      element(
        'div',
        { class: 'actions' },
        ...(several || at === null ? [] : placeButtons(link, alternatives[at], at)),
        confirmable
          ? button(t('Confirm'), `confirm:${mappingId}`, () => act.confirm(row, link), {
              label: t('Confirm: {name}', { name }),
              class: null
            })
          : null,
        link.status !== 'rejected' && !isRejecting
          ? button(t('Reject'), `reject:${mappingId}`, () => act.startReject(row, link), {
              label: t('Reject: {name}', { name })
            })
          : null,
        button(t('History'), `history:${mappingId}`, () => act.toggleHistory(link), {
          label: t('History: {name}', { name }),
          'aria-expanded': String(shown)
        })
      ),
      isRejecting ? rejectForm(row, link) : null,
      shown ? history(link) : null
    )
    node.dataset.status = link.status
    return node
  }

  function approvedText({ requirement, scenario, rest }) {
    const parts = [
      ...(scenario
        ? [
            ['Given', scenario.given],
            ['When', scenario.when],
            ['Then', scenario.outcome],
            ...scenario.mustNot.map((text) => ['Must not happen', text])
          ]
        : []),
      ...(rest ? [['Approved text', rest.text]] : []),
      ...(requirement.verificationWording
        ? [['How to check it', requirement.verificationWording]]
        : [])
    ]
    return element(
      'dl',
      {},
      ...parts.flatMap(([title, text]) => [element('dt', {}, t(title)), element('dd', {}, text)])
    )
  }

  function detail(row) {
    // A row of the selected step only names a requirement, which is read when it is opened.
    const whole = row.is === 'link' ? row.whole : row
    if (!whole) {
      return [element('p', {}, row.problem ?? t('Loading…'))]
    }
    const isApproved = whole.is === 'obligation'
    const isLinking = isApproved && model.form?.kind === 'link' && model.form.rowId === row.id
    return [
      ...(isApproved
        ? [line(requirementWords(whole.requirement, t).join(' · ')), approvedText(whole)]
        : [line(t('Requirement {id}', { id: whole.requirementId }))]),
      ...(row.is === 'link' ? [line(statusWords(whole, t).join(' · '))] : []),
      proofOf(row, whole, model),
      runsOf(row, whole, model),
      element('h3', {}, t('Links')),
      whole.links.length > 0
        ? element('ul', {}, ...whole.links.map((link) => linkItem(row, link)))
        : element('p', {}, t('No code is linked to this yet.')),
      whole.linksOmitted > 0
        ? line(t('More of this was left out: {count}', { count: whole.linksOmitted }))
        : null,
      isLinking ? linkForm({ ...whole, id: row.id }) : null,
      isApproved && !isLinking && model.canLink
        ? element(
            'div',
            { class: 'actions' },
            button(t('Link the selected step'), `link:${row.id}`, () => act.startLink(row), {
              label: t('Link the selected step: {name}', { name: rowName(row, t) })
            })
          )
        : null
    ].filter(Boolean)
  }

  function rowItem(row) {
    const isOpen = model.opened.has(row.id)
    const node = element(
      'li',
      {},
      button('', `row:${row.id}`, () => act.toggle(row), {
        class: 'quiet row',
        'aria-expanded': String(isOpen)
      }),
      isOpen ? element('div', { class: 'detail' }, ...detail(row)) : null
    )
    node.firstElementChild.append(
      element('span', { class: 'name' }, rowName(row, t)),
      ' ',
      line(rowWords(row, t).join(' · '))
    )
    node.dataset.row = row.id
    node.dataset.status = row.status
    return node
  }

  const keyed = (key) =>
    [...root.querySelectorAll('[data-key]')].find((node) => node.dataset.key === key)

  function focusOn(...keys) {
    const node = keys.map(keyed).find((one) => one && !one.disabled)
    ;(node ?? root.querySelector('h2')).focus()
  }

  /** The way to each scenario that a run disagrees with, also when the list leaves it out. */
  function disagreementHint(scenarios) {
    return element(
      'p',
      {},
      t('Scenarios that recorded runs disagree with: {count}', { count: scenarios.length }),
      ...scenarios.flatMap((scenario) => [
        ' ',
        button(
          t('Show {name}', { name: scenarioName(scenario) }),
          `disagreement:${scenario.scenarioId}`,
          () => act.showScenario(scenario)
        )
      ])
    )
  }

  /** Draws the list again and keeps the keyboard, and the place in a text, where they were. */
  function draw() {
    const { activeElement } = document
    const held = [hints, list].some((part) => part.contains(activeElement)) ? activeElement : null
    const row = held?.closest('[data-row]')?.dataset.row
    const { selectionStart, selectionEnd } = held?.matches('textarea') ? held : {}
    const { disagreements } = model
    hints.replaceChildren(
      ...model.hints.map((text) => element('p', {}, text)),
      ...(disagreements.length > 0 ? [disagreementHint(disagreements)] : [])
    )
    list.replaceChildren(...model.rows.map(rowItem))
    if (!held) {
      return
    }
    const again = keyed(held.dataset.key) ?? keyed(`row:${row}`) ?? root.querySelector('h2')
    again.focus({ preventScroll: true })
    if (selectionStart !== undefined && again.matches('textarea')) {
      again.setSelectionRange(selectionStart, selectionEnd)
    }
  }

  objective.addEventListener('change', () => act.choose(objective.value))
  filter.addEventListener('change', () => act.show(filter.value))
  more.addEventListener('click', () => act.more())
  root.querySelector('.close').addEventListener('click', () => act.close())

  return {
    focusOn,
    /** False when what had this key is gone, such as after the list changed. */
    returnTo(key) {
      const node = keyed(key)
      node?.focus()
      return node !== undefined
    },
    busy(is) {
      if (is) {
        root.setAttribute('aria-busy', 'true')
      } else {
        root.removeAttribute('aria-busy')
      }
    },
    clear() {
      model = null
      root.hidden = true
      root.removeAttribute('aria-busy')
      objective.replaceChildren()
      filter.selectedIndex = 0
      hints.replaceChildren()
      list.replaceChildren()
      more.hidden = true
    },
    render(next) {
      model = next
      root.hidden = false
      objective.replaceChildren(
        ...model.objectives.map((one) =>
          element('option', { value: one.objectiveId }, objectiveText(one, t))
        )
      )
      objective.value = model.chosen ?? ''
      // The links of one step can belong to any objective.
      objective.disabled = model.objectives.length === 0 || model.show === 'step'
      filter.value = model.show
      draw()
      more.hidden = !model.more
    }
  }
}
