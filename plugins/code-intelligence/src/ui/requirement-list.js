import { createRequirementView } from './requirement-view.js'
import { changeRefusalText, countsText, gapText } from './requirement-wording.js'

const COMMAND = 'explorer.requirements'
/** Pages of 25 objectives, which come newest first. */
const OBJECTIVE_PAGES = 4
const SELECTION_DELAY_MS = 300
/** Rows that a saved view remembers as open. */
const MAX_SAVED_ROWS = 20
const SHOWN = ['attention', 'all', 'step']

/** Turns one member of a set on or off, and says which it is now. */
function flip(members, one) {
  if (members.delete(one)) {
    return false
  }
  members.add(one)
  return true
}

const obligationIn = ({ obligations }, { requirementId, scenarioId }) =>
  obligations.find(
    (one) =>
      one.scenarioId === scenarioId && (scenarioId !== null || one.requirementId === requirementId)
  )

/** The objective of this workspace that says most, or else one that still runs. */
function preferred(objectives, workspaceId) {
  const here = objectives.filter((one) => one.workspaceId === workspaceId)
  return (
    here.find(({ status, ended }) => status === 'approved' && !ended) ??
    here.find(({ ended }) => !ended) ??
    here[0] ??
    objectives.find(({ ended }) => !ended) ??
    objectives[0]
  ).objectiveId
}

/** One row for each scenario that the links of a step belong to. */
function rowsOfStep(links) {
  const groups = new Map()
  for (const one of links) {
    const id = JSON.stringify([one.objectiveId, one.scenarioId ?? one.requirementId])
    groups.set(id, [...(groups.get(id) ?? []), one])
  }
  return [...groups].map(([id, own]) => {
    const [{ objectiveId, requirementId, scenarioId, title }] = own
    // One step can have a link that holds beside one that was rejected.
    const best = ['confirmed', 'proposed'].map((status) =>
      own.find(({ link }) => link.status === status)
    )
    const { status, reason } = (best.find(Boolean) ?? own[0]).link
    return {
      is: 'link',
      id,
      objectiveId,
      requirementId,
      scenarioId,
      title,
      status,
      reason,
      links: own.map((one) => one.link),
      linksOmitted: 0,
      whole: null
    }
  })
}

/**
 * What the owner approved with the code it is linked to, read again each time it is shown. Reading
 * changes nothing. A decision is only made with a button here, against the version on the screen.
 */
export function createRequirementList(
  { offer, root },
  { t, language, ask, askPlain, say, sources, place, selected, showPath }
) {
  const toggle = offer.querySelector('button')
  let isOpen = false
  let turns = 0
  /** Raised when the project or its grant is gone, so that a late answer to a decision is dropped. */
  let epoch = 0
  let request = null
  let isSaving = false
  let moved = null
  /** What is on the screen, or null before the first answer. */
  let page = null
  let chosen = null
  let show = SHOWN[0]
  let opened = new Set()
  let openHistories = new Set()
  let choices = new Map()
  let form = null
  /** The code that the links on the screen were asked for. */
  let askedOf

  const view = createRequirementView(root, {
    t,
    language,
    act: {
      choose(objectiveId) {
        chosen = objectiveId
        forget()
        void load({ told: true })
      },
      show(next) {
        show = next
        forget()
        void load({ told: true })
      },
      more: () => void loadMore(),
      close: leave,
      toggle(row) {
        const isOpened = flip(opened, row.id)
        if (!isOpened && form?.rowId === row.id) {
          form = null
        }
        render()
        if (row.is === 'link' && isOpened) {
          void load()
        }
      },
      toggleHistory({ linkId }) {
        if (flip(openHistories, linkId)) {
          void load()
        } else {
          render()
        }
      },
      showSource({ path, range, contentDigest }, key) {
        const { generationId } = page
        void sources.show({ path, range, contentDigest, generationId }, () => view.returnTo(key))
      },
      showPath: ({ path, symbol }) => showPath({ path, symbol }),
      startLink(row) {
        const code = selected()
        if (!code?.target) {
          say(gapText('nothing_selected', t), true)
          return
        }
        const values = { rationale: '', confidence: 'medium', replaces: '' }
        form = { kind: 'link', rowId: row.id, code, values }
        render()
        view.focusOn(`words:${row.id}`)
      },
      startReject(row, { mappingId }) {
        form = { kind: 'reject', rowId: row.id, mappingId, values: { reason: '' } }
        render()
        view.focusOn(`words:${mappingId}`)
      },
      cancel: closeForm,
      suggest: (row) => void suggest(row),
      confirm: (row, link) => void confirm(row, link),
      reject: (row, link) => void reject(row, link)
    }
  })

  function render() {
    if (!page) {
      return
    }
    view.render({
      ...page,
      chosen,
      show,
      opened,
      choices,
      form,
      hints: hintsOf(page),
      more: page.cursor !== null,
      histories: new Map(page.histories.filter(([linkId]) => openHistories.has(linkId))),
      canLink: place().index !== null,
      canDecide: page.generationId !== null
    })
  }

  /** Why the list is empty, or null when it isn't. */
  function emptyText({ gap, approval, rows }) {
    if (gap) {
      return gapText(gap, t)
    }
    if (rows.length > 0) {
      return null
    }
    if (show === 'step') {
      return t('No requirement is linked to the selected step.')
    }
    return t(
      show === 'attention' && approval?.complete
        ? 'Nothing needs attention. Every approved requirement of this objective is linked.'
        : 'Nothing to show in the part that was read.'
    )
  }

  function hintsOf(shown) {
    const { approval, counts, rows, objectivesOmitted } = shown
    const unread = rows.find(({ status }) => status === 'unavailable')?.reason
    return [
      shown.objectivesLeft && t('Only the newest objectives are listed.'),
      approval?.changePending && t('A change to these requirements waits for your approval.'),
      approval?.sourceChanged && t('The source changed after this approval.'),
      approval?.complete === false &&
        t("Part of the approved requirements wasn't read, so there are no totals."),
      shown.otherIndex &&
        t('This version has no index, so links are compared with the working files.'),
      unread && gapText(unread, t),
      shown.limited && t('This took too long, so something can be missing.'),
      objectivesOmitted > 0 &&
        t("Objectives that weren't read: {count}", { count: objectivesOmitted }),
      counts && countsText(counts, t),
      emptyText(shown)
    ].filter(Boolean)
  }

  /** What was opened or half written belongs to the list that it was opened in. */
  function forget() {
    opened = new Set()
    openHistories = new Set()
    choices = new Map()
    form = null
  }

  function stop() {
    turns += 1
    clearTimeout(moved)
    if (request) {
      void askPlain('explorer.cancel', { target: request })
      request = null
    }
  }

  function clear() {
    epoch += 1
    stop()
    forget()
    isOpen = false
    isSaving = false
    page = null
    chosen = null
    show = SHOWN[0]
    toggle.setAttribute('aria-expanded', 'false')
    view.clear()
  }

  function leave() {
    clear()
    say('')
    toggle.focus()
  }

  function closeForm() {
    const { kind, rowId, mappingId } = form
    form = null
    render()
    view.focusOn(kind === 'link' ? `link:${rowId}` : `reject:${mappingId}`, `row:${rowId}`)
  }

  /** Null when nobody waits for the answer any more. */
  async function read(turn, input) {
    const id = crypto.randomUUID()
    request = id
    const { workspaceId } = place().view
    const answer = await ask(COMMAND, { requestId: id, workspaceId, ...input })
    if (turn !== turns) {
      return null
    }
    request = null
    return answer ?? { status: 'unavailable', reason: 'offline' }
  }

  const empty = (gap) => ({
    objectives: [],
    objectivesLeft: false,
    gap,
    approval: null,
    counts: null,
    rows: [],
    cursor: null,
    histories: [],
    generationId: null,
    otherIndex: false,
    limited: false,
    objectivesOmitted: 0
  })

  async function readObjectives(turn) {
    const objectives = []
    let cursor = null
    let complete = true
    for (let at = 0; at < OBJECTIVE_PAGES; at += 1) {
      const answer = await read(turn, cursor ? { cursor } : {})
      if (!answer) {
        return null
      }
      if (answer.status !== 'ok') {
        return { objectives: [], gap: answer.reason }
      }
      objectives.push(...answer.objectives)
      ;({ cursor, complete } = answer)
      if (cursor === null) {
        break
      }
    }
    return { objectives, gap: null, objectivesLeft: cursor !== null || !complete }
  }

  /** What to ask for the list, or null while no code is selected. */
  function question() {
    if (show !== 'step') {
      return { of: { objectiveId: chosen }, show }
    }
    const of = selected()?.of
    askedOf = JSON.stringify(of)
    return of ? { of } : null
  }

  function pageFrom(answer, before) {
    const { approvalRevision, changePending, sourceChanged, complete, generation, limits } = answer
    const approval =
      show === 'step' ? null : { approvalRevision, changePending, sourceChanged, complete }
    const scope = { objectiveId: chosen, approvalRevision }
    const rows =
      show === 'step'
        ? rowsOfStep([...(before?.links ?? []), ...answer.links])
        : [...(before?.rows ?? []), ...answer.obligations.map((row) => ({ ...row, scope }))]
    return {
      gap: null,
      approval,
      counts: answer.counts ?? null,
      rows,
      links: [...(before?.links ?? []), ...(answer.links ?? [])],
      cursor: answer.cursor,
      generationId: generation?.id ?? null,
      otherIndex: generation !== null && place().index === null,
      limited: limits.some((limit) => limit === 'time' || limit === 'source_bytes'),
      objectivesOmitted: answer.objectivesOmitted ?? 0
    }
  }

  /** Reads as many rows as are on the screen, or one page more. Null when it was replaced. */
  async function readRows(turn, wanted) {
    const asked = question()
    if (!asked) {
      return empty('nothing_selected')
    }
    let found = null
    let hasRestarted = false
    for (;;) {
      const cursor = found?.cursor
      const answer = await read(turn, { ...asked, ...(cursor ? { cursor } : {}) })
      if (!answer) {
        return null
      }
      const isOld = answer.status === 'stale' || (cursor && answer.current === false)
      if (isOld && !hasRestarted) {
        // Pages of two approvals or two indexes don't fit together, so the list starts over once.
        hasRestarted = true
        found = null
        continue
      }
      if (answer.status !== 'ok') {
        return empty(answer.reason)
      }
      found = pageFrom(answer, found)
      if (found.cursor === null || found.rows.length >= wanted) {
        return found
      }
    }
  }

  /** Reads the requirement behind each open row of a step. */
  async function readWhole(turn, rows) {
    const whole = []
    for (const row of rows) {
      if (!opened.has(row.id)) {
        whole.push(row)
        continue
      }
      const { objectiveId, requirementId, scenarioId } = row
      const answer = await read(turn, {
        of: { objectiveId, requirementId, ...(scenarioId === null ? {} : { scenarioId }) }
      })
      if (!answer) {
        return null
      }
      const found = answer.status === 'ok' ? obligationIn(answer, row) : null
      const scope = { objectiveId, approvalRevision: answer.approvalRevision }
      whole.push(
        found
          ? { ...row, whole: { ...found, scope } }
          : { ...row, problem: gapText(answer.reason ?? 'requirement_unknown', t) }
      )
    }
    return whole
  }

  async function readHistories(turn, rows) {
    const known = new Set(
      rows.flatMap((row) => (row.whole ?? row).links).map(({ linkId }) => linkId)
    )
    const histories = []
    for (const linkId of openHistories) {
      if (known.has(linkId)) {
        const answer = await read(turn, { of: { linkId } })
        if (!answer) {
          return null
        }
        histories.push([linkId, answer.status === 'ok' ? answer.versions : []])
      }
    }
    return histories
  }

  async function readPage(turn, wanted) {
    if (!place().view) {
      return empty('no_workspace')
    }
    const listed = await readObjectives(turn)
    if (!listed) {
      return null
    }
    const { objectives, objectivesLeft, gap } = listed
    if (gap !== null || objectives.length === 0) {
      return { ...empty(gap === null ? 'no_objectives' : gap), objectives }
    }
    if (!objectives.some(({ objectiveId }) => objectiveId === chosen)) {
      chosen = preferred(objectives, place().view.workspaceId)
    }
    const found = await readRows(turn, wanted)
    const rows = found && show === 'step' ? await readWhole(turn, found.rows) : found?.rows
    const histories = rows ? await readHistories(turn, rows) : null
    return histories && { ...found, rows, histories, objectives, objectivesLeft }
  }

  /** Reads everything on the screen again. False when a later request took over. */
  async function load({ told = false, quiet = false, more = 0 } = {}) {
    stop()
    const turn = turns
    if (!quiet) {
      view.busy(true)
    }
    if (told) {
      say(t('Loading…'))
    }
    const next = await readPage(turn, (page?.rows.length ?? 0) + more)
    if (!next || turn !== turns) {
      return false
    }
    view.busy(false)
    if (!quiet || JSON.stringify(next) !== JSON.stringify(page)) {
      page = next
      render()
    }
    if (told) {
      const { rows, cursor } = page
      const text = cursor
        ? 'Requirements shown: {count}. There are more.'
        : 'Requirements shown: {count}.'
      say(emptyText(page) ?? t(text, { count: rows.length }))
    }
    return true
  }

  async function loadMore() {
    const known = new Set(page.rows.map(({ id }) => id))
    if (await load({ told: true, more: 1 })) {
      view.focusOn(`row:${page.rows.find(({ id }) => !known.has(id))?.id}`)
    }
  }

  /** Sends one change. Whatever the answer is, the list then shows what is stored now. */
  async function change(row, input, { done, focus }) {
    if (isSaving) {
      return
    }
    const asked = epoch
    isSaving = true
    view.busy(true)
    const answer = await askPlain('explorer.mapping', { change: input })
    if (asked !== epoch) {
      return
    }
    isSaving = false
    const saved = answer?.status === 'ok'
    if (saved) {
      form = null
      opened.add(row.id)
    }
    if (answer) {
      await load()
    }
    if (asked !== epoch) {
      return
    }
    view.busy(false)
    say(saved ? done(answer) : changeRefusalText(answer?.reason, t), !saved)
    if (saved) {
      view.focusOn(...focus(answer), `row:${row.id}`)
    }
  }

  function suggest({ id, requirementId, scenarioId, scope }) {
    const { code, values } = form
    const rationale = values.rationale.trim()
    if (rationale === '') {
      say(changeRefusalText('no_rationale', t), true)
      view.focusOn(`words:${id}`)
      return null
    }
    return change(
      { id },
      {
        action: 'propose',
        link: {
          workspaceId: place().view.workspaceId,
          generationId: page.generationId,
          ...scope,
          requirementId,
          scenarioId,
          targets: [code.target],
          rationale,
          confidence: values.confidence,
          ...(values.replaces ? { replaces: values.replaces } : {})
        }
      },
      {
        done: ({ created }) =>
          t(
            created
              ? 'Link suggested. It counts once somebody confirms it.'
              : 'This link was already suggested.'
          ),
        focus: ({ link }) => [`choice:${link.mappingId}:0`, `confirm:${link.mappingId}`]
      }
    )
  }

  function confirm(row, { mappingId, revision, alternatives }) {
    const choice = choices.get(mappingId)
    if (alternatives.length > 1 && choice === undefined) {
      say(changeRefusalText('choice_required', t), true)
      return null
    }
    const { generationId } = page
    return change(
      row,
      {
        action: 'confirm',
        mappingId,
        revision,
        generationId,
        ...(choice === undefined ? {} : { choice })
      },
      { done: () => t('Link confirmed.'), focus: () => [] }
    )
  }

  function reject(row, { mappingId, revision }) {
    const reason = form.values.reason.trim()
    return change(
      row,
      { action: 'reject', mappingId, revision, ...(reason ? { reason } : {}) },
      { done: () => t('Link rejected.'), focus: () => [] }
    )
  }

  async function open({ focus }) {
    isOpen = true
    toggle.setAttribute('aria-expanded', 'true')
    const loaded = load({ told: focus })
    root.hidden = false
    if (focus) {
      root.querySelector('h2').focus()
    }
    await loaded
  }

  toggle.addEventListener('click', () => (isOpen ? leave() : void open({ focus: true })))
  root.addEventListener('keydown', (event) => {
    // A select closes its own list with this key, and an input method its suggestions.
    if (event.key !== 'Escape' || event.isComposing || event.target.closest('select')) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const row = event.target.closest('[data-row]')?.dataset.row
    if (sources.shown()) {
      sources.close()
    } else if (form) {
      closeForm()
    } else if (opened.has(row)) {
      opened.delete(row)
      render()
      view.focusOn(`row:${row}`)
    } else {
      leave()
    }
  })

  return {
    clear,
    /** Whether a project is open to ask about. */
    offer(is) {
      offer.hidden = !is
    },
    /** Reads the list again for another index. What was half written pointed into the last one. */
    reload() {
      if (isOpen) {
        form = null
        void load()
      }
    },
    /** Looks for a change without a word, and leaves a question alone that is still on its way. */
    recheck() {
      if (isOpen && !request && !isSaving) {
        void load({ quiet: true })
      }
    },
    /** Another item of the tree was selected, which only the links of one step depend on. */
    selectionMoved() {
      clearTimeout(moved)
      if (!isOpen || show !== 'step') {
        return
      }
      moved = setTimeout(() => {
        // Someone who is writing keeps what they write, and the step that it is about.
        if (!form && JSON.stringify(selected()?.of) !== askedOf) {
          forget()
          void load()
        }
      }, SELECTION_DELAY_MS)
    },
    /** What to read again after a reload. Nothing that was read is kept anywhere. */
    capture: () => (isOpen ? { chosen, show, opened: [...opened].slice(0, MAX_SAVED_ROWS) } : null),
    restore(saved) {
      chosen = typeof saved.chosen === 'string' ? saved.chosen : null
      show = SHOWN.includes(saved.show) ? saved.show : SHOWN[0]
      opened = new Set(Array.isArray(saved.opened) ? saved.opened : [])
      void open({ focus: false })
    }
  }
}
