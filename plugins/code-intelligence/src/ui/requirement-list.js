import { copyText } from '@quirky/plugin-sdk/copy-text'
import { createObservedRequirements } from './observed-requirements.js'
import {
  clockText,
  comparisonHints,
  requirementCountsText,
  verificationHint
} from './proof-wording.js'
import { restingUntil } from './question-rest.js'
import { noWorkspace, readDetails, readPage, versionsOf } from './requirement-pages.js'
import { createRequirementView } from './requirement-view.js'
import { changeRefusalText, countsText, gapText } from './requirement-wording.js'

const SELECTION_DELAY_MS = 300
/** Rows that a saved view remembers as open. */
const MAX_SAVED_ROWS = 20
const SHOWN = ['attention', 'all', 'step']

function flip(members, one) {
  if (!members.delete(one)) {
    members.add(one)
  }
}

/**
 * What the owner approved with the code it is linked to and what an independent review said, read
 * again each time it is shown. Reading changes nothing. Only a link is decided about with a button
 * here, against the version on the screen, and never whether a requirement is met.
 */
export function createRequirementList(
  { offer, root },
  {
    t,
    language,
    ask,
    askPlain,
    say,
    sources,
    place,
    comparison,
    checkIndex,
    selected,
    showPath,
    showRun,
    showChange,
    linksChanged
  }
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
  /** Rows whose other reviews are open. */
  let openReviews = new Set()
  /** Rules whose runs of other versions are open, by their mapping. */
  let openRuns = new Set()
  /** Changes that the comparison beside this doesn't list, so nothing can be shown for them. */
  let unlisted = new Set()
  let choices = new Map()
  let form = null
  /** What the list was last asked for, or null before the first time. */
  let question = null
  /** The turn that reads the list, until it is done. */
  let listing = null
  /** A verdict reads every file of the workspace, so nobody looks again on their own before this. */
  let restUntil = 0
  /** Puts the keyboard back on what led here from another view. False when that is gone. */
  let returnFocus = null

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
        if (opened.has(row.id)) {
          closeRow(row.id)
          return
        }
        opened.add(row.id)
        if (row.is === 'link') {
          void loadDetails()
        } else {
          render()
          followRuns()
        }
      },
      toggleRuns(mappingId) {
        flip(openRuns, mappingId)
        render()
      },
      toggleHistory({ linkId }) {
        flip(openHistories, linkId)
        void loadDetails()
      },
      toggleReviews(row) {
        flip(openReviews, row.id)
        void loadDetails()
      },
      copyEvidence(id) {
        const copied = copyText(id)
        say(t(copied ? 'Copied.' : "Couldn't copy it. The evidence ID is {id}.", { id }), !copied)
      },
      async showChange(id) {
        if ((await showChange(id)) === false && page) {
          unlisted.add(id)
          render()
          say(t("This change isn't in the list of the comparison."), true)
        }
      },
      showSource({ path, range, contentDigest, generationId = page.generationId }, key) {
        void sources.show({ path, range, contentDigest, generationId }, () => view.returnTo(key))
      },
      showPath: ({ path, symbol }) => showPath({ path, symbol }),
      showRun: (run, key) => showRun(run, () => view.returnTo(key)),
      showScenario: (scenario) => void showScenario(scenario),
      startLink(row) {
        const code = selected()
        if (!code?.target) {
          say(gapText(code?.isGone ? 'selection_gone' : 'nothing_selected', t), true)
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

  const runs = createObservedRequirements({ ask, askPlain, changed: render })

  /** Asks what runs show about the list on the screen, without letting anything wait for it. */
  function followRuns() {
    if (page.gap !== null || page.generationId === null) {
      runs.clear()
      return
    }
    // A row of the selected step can be of any objective, and is asked about once it is open.
    const open = page.rows.flatMap((row) => (opened.has(row.id) ? [row.whole ?? row] : []))
    void runs.follow({
      versions: versionsOf(question),
      generationId: page.generationId,
      approvalRevision: page.approval?.approvalRevision ?? null,
      objectiveId: question.show === 'step' ? null : chosen,
      rows: open.filter(({ evidence }) => evidence),
      links: page.rows.flatMap((row) => (row.whole ?? row).links)
    })
  }

  function closeRow(id) {
    opened.delete(id)
    openReviews.delete(id)
    if (form?.rowId === id) {
      form = null
    }
    render()
  }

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
      openReviews,
      otherReviews: new Map(page.otherReviews),
      openRuns,
      observed: runs.of,
      disagreements: runs.disagreements(),
      /** Whether the changes can be selected in the tree. */
      canShow: (id) =>
        question.comparison !== null && question.comparison === comparison() && !unlisted.has(id),
      canLink: place().index !== null,
      canDecide: page.generationId !== null
    })
  }

  /** Whether every single thing was read that could still need attention. */
  const isWhole = ({ approval, verification, compared, limits, isCurrent }) =>
    isCurrent &&
    approval.complete &&
    limits.length === 0 &&
    (compared === null || compared.complete) &&
    verificationHint(verification, t) === null

  /** Why the list is empty, or null when it isn't. */
  function emptyText(shown) {
    const { gap, rows, verification } = shown
    if (gap) {
      return gapText(gap, t)
    }
    if (rows.length > 0) {
      return null
    }
    if (show === 'step') {
      return t('No requirement is linked to the selected step.')
    }
    if (show === 'all') {
      return t('Nothing to show in the part that was read.')
    }
    return isWhole(shown)
      ? t(
          'Nothing needs attention. Every approved requirement is linked, and verified when checked at {time}.',
          { time: clockText(verification.asOfMs, language) }
        )
      : t('No gaps were found in what could be checked.')
  }

  function hintsOf(shown) {
    const { approval, verification, compared, counts, rows, limits, objectivesOmitted } = shown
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
      limits.some((limit) => limit === 'time' || limit === 'source_bytes') &&
        t('This took too long, so something can be missing.'),
      verification && verificationHint(verification, t),
      ...(compared ? comparisonHints(compared, t) : []),
      objectivesOmitted > 0 &&
        t("Objectives that weren't read: {count}", { count: objectivesOmitted }),
      counts && countsText(counts.links, t),
      counts && requirementCountsText(counts.requirements, verification, language, t),
      emptyText(shown)
    ].filter(Boolean)
  }

  /** What was opened or half written belongs to the list that it was opened in. */
  function forget() {
    opened = new Set()
    openHistories = new Set()
    openReviews = new Set()
    openRuns = new Set()
    unlisted = new Set()
    choices = new Map()
    form = null
  }

  /** Starts a turn, and stops the question that the last one still waits for. */
  function nextTurn() {
    turns += 1
    if (request) {
      void askPlain('explorer.cancel', { target: request })
      request = null
    }
    return turns
  }

  function clear() {
    epoch += 1
    clearTimeout(moved)
    nextTurn()
    runs.clear()
    forget()
    isOpen = false
    isSaving = false
    page = null
    chosen = null
    question = null
    returnFocus = null
    restUntil = 0
    show = SHOWN[0]
    toggle.setAttribute('aria-expanded', 'false')
    view.clear()
  }

  function leave() {
    const returned = returnFocus
    clear()
    say('')
    if (!returned?.()) {
      toggle.focus()
    }
  }

  function closeForm() {
    const { kind, rowId, mappingId } = form
    form = null
    render()
    view.focusOn(kind === 'link' ? `link:${rowId}` : `reject:${mappingId}`, `row:${rowId}`)
  }

  /** Reads for one turn, and answers null when nobody waits for it any more. */
  const readFor = (turn) => async (command, input) => {
    const id = crypto.randomUUID()
    request = id
    // A comparison names its own two versions, so nothing says which index is chosen here.
    const send = input.contextId ? askPlain : ask
    const answer = await send(command, { requestId: id, ...input })
    if (turn !== turns) {
      return null
    }
    request = null
    return answer ?? { status: 'unavailable', reason: 'offline' }
  }

  async function readList(turn, wanted, sought) {
    const { view: shown, index } = place()
    const of = show === 'step' ? selected()?.of : null
    question = {
      chosen,
      show,
      of,
      workspaceId: shown?.workspaceId,
      index,
      comparison: comparison()
    }
    if (!shown) {
      return noWorkspace()
    }
    const read = readFor(turn)
    const next = await readPage(read, { ...question, wanted, sought }, checkIndex)
    return next && readOpened(read, { ...next, otherReviews: page?.otherReviews ?? [] })
  }

  const readOpened = (read, shown) =>
    readDetails(read, shown, { ...question, opened, openHistories, openReviews }, t)

  /** Reads everything on the screen again. False when a later request took over. */
  async function load({ told = false, quiet = false, more = 0, sought = null } = {}) {
    clearTimeout(moved)
    const turn = nextTurn()
    listing = turn
    if (!quiet) {
      view.busy(true)
    }
    if (told) {
      say(t('Loading…'))
    }
    const began = performance.now()
    const next = await readList(turn, (page?.rows.length ?? 0) + more, sought)
    if (!next || turn !== turns) {
      return false
    }
    listing = null
    view.busy(false)
    ;({ chosen } = next)
    // What couldn't be read is worth another try as soon as anyone looks again.
    restUntil = next.gap === null ? restingUntil(began) : 0
    if (!quiet || JSON.stringify(next) !== JSON.stringify(page)) {
      page = next
      render()
    }
    followRuns()
    if (told) {
      const { rows, cursor } = page
      const text = cursor
        ? 'Requirements shown: {count}. There are more.'
        : 'Requirements shown: {count}.'
      say(emptyText(page) ?? t(text, { count: rows.length }))
    }
    return true
  }

  /** Reads only what was just opened. The rest of the screen stays as it was read. */
  async function loadDetails() {
    render()
    if (listing === turns) {
      // The list on its way was asked for without this.
      void load()
      return
    }
    const turn = nextTurn()
    view.busy(true)
    const next = await readOpened(readFor(turn), page)
    if (next && turn === turns) {
      view.busy(false)
      page = next
      render()
      followRuns()
    }
  }

  async function loadMore() {
    const known = new Set(page.rows.map(({ id }) => id))
    if (await load({ told: true, more: 1 })) {
      view.focusOn(`row:${page.rows.find(({ id }) => !known.has(id))?.id}`)
    }
  }

  /** Opens the row of a scenario, and lists every requirement when the filter leaves it out. */
  async function showScenario({ scenarioId }) {
    const rowIn = () => page.rows.find((row) => row.scenarioId === scenarioId)
    if (!rowIn() && show !== 'all') {
      show = 'all'
      forget()
      if (!(await load({ told: true }))) {
        return
      }
    }
    while (!rowIn() && page.cursor !== null) {
      if (!(await load({ told: true, more: 1 }))) {
        return
      }
    }
    const row = rowIn()
    if (!row) {
      say(gapText('scenario_unknown', t), true)
      return
    }
    opened.add(row.id)
    render()
    followRuns()
    view.focusOn(`row:${row.id}`)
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
      linksChanged()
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

  async function open({ focus, sought = null }) {
    isOpen = true
    toggle.setAttribute('aria-expanded', 'true')
    const loaded = load({ told: focus, sought })
    root.hidden = false
    if (focus) {
      root.querySelector('h2').focus()
    }
    return loaded
  }

  /** Opens the list at one approved scenario that another view names. */
  async function reveal(scenario, back) {
    const { objectiveId, scenarioId } = scenario
    forget()
    chosen = objectiveId
    show = 'all'
    returnFocus = back
    if (!(await open({ focus: true, sought: scenario })) || page.gap !== null) {
      return
    }
    const row = page.rows.find((one) => one.scenarioId === scenarioId)
    if (chosen !== objectiveId || !row) {
      say(gapText('scenario_unknown', t), true)
      return
    }
    opened.add(row.id)
    render()
    view.focusOn(`row:${row.id}`)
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
      closeRow(row)
      view.focusOn(`row:${row}`)
    } else {
      leave()
    }
  })

  return {
    clear,
    reveal: (scenario, back) => void reveal(scenario, back),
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
    /** The tree shows another comparison, or none any more. What was read about it isn't true here. */
    comparisonMoved() {
      if (isOpen && question && comparison() !== question.comparison) {
        unlisted = new Set()
        void load()
      }
    },
    /** Looks for a change without a word, and leaves a question alone that is still on its way. */
    recheck() {
      if (isOpen) {
        void runs.recheck()
      }
      const isReading = request !== null || listing === turns
      if (isOpen && !isReading && !isSaving && performance.now() >= restUntil) {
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
        if (!form && JSON.stringify(selected()?.of) !== JSON.stringify(question.of)) {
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
