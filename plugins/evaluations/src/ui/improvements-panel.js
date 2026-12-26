import { button } from './datasets-view.js'
import { el } from './element.js'
import { findingsPage, improvementCounts } from './findings-view.js'
import { panelRequests } from './panel-requests.js'
import { dollars, proposalPage } from './proposal-view.js'

const WEEK_MS = 604_800_000

/** What keeps coming back in finished work, and the changes a person may try. */
export function improvementsPanel(parts) {
  const { t, has, state, say, draw, explain, reasonText, openSearch, openExperiment } = parts
  const start = () => ({
    proposalId: null,
    drafting: null,
    findingsPages: [null],
    changesPages: [null]
  })
  const view = start()
  let version = 0
  let visit = 0
  /** The last request without an answer. Sent again as it was, it can't be carried out twice. */
  let unanswered = { text: '', operationId: '' }
  const { call, complain } = panelRequests({ t, has, state, say })

  function reset(opened = {}) {
    version += 1
    visit += 1
    Object.assign(view, start(), opened)
  }

  function navigate(changes, focus) {
    Object.assign(view, changes)
    show(focus).catch(explain)
  }

  function operationFor(input) {
    const text = JSON.stringify([state.projectKey, input])
    if (unanswered.text !== text) {
      const operationId = `panel_${Date.now()}_${Math.random().toString(36).slice(2)}`
      unanswered = { text, operationId }
    }
    return unanswered.operationId
  }

  /** `done(result)` may move on. A refused decision draws the newest state, and then says why. */
  async function act(input, { focus = 'heading', done = () => {} } = {}) {
    const current = visit
    say(t('working'))
    const isRepeatable = ['analyze', 'schedule', 'record-family', 'withdraw-family'].includes(
      input.action
    )
    const result = await call(
      'proposals.act',
      isRepeatable ? input : { ...input, operationId: operationFor(input) }
    )
    unanswered = { text: '', operationId: '' }
    if (current !== visit) {
      return
    }
    if (result.problem) {
      complain(result)
      return
    }
    const said = (result.reasons ?? []).map(reasonText).join(' ')
    if (result.ok) {
      done(result)
    } else if (view.drafting) {
      // Drawing again would lose what was typed.
      say(said, true)
      return
    }
    const wasDrawn = await show(focus)
    if (wasDrawn && current === visit) {
      say(said || t('done'), !result.ok)
    }
  }

  const run = (input, options) => void act(input, options).catch(explain)

  function draft(findingId, { limit, attemptLimit, ...terms }) {
    const spendLimitMicros = dollars(limit)
    const attemptCostMicros = dollars(attemptLimit)
    const isComplete = Object.values(terms).every((term) => term !== '')
    if (!isComplete || spendLimitMicros === null || attemptCostMicros === null) {
      say(t('improvements.termsNeeded'), true)
      return
    }
    run(
      { action: 'draft', findingId, ...terms, spendLimitMicros, attemptCostMicros },
      { done: ({ proposalId }) => Object.assign(view, { drafting: null, proposalId }) }
    )
  }

  function turnPage(name, cursor) {
    const key = `${name}Pages`
    const pages = view[key]
    navigate({ [key]: cursor ? [...pages, cursor] : pages.slice(0, -1), drafting: null }, 'heading')
  }

  function findings(data, changes) {
    return findingsPage(
      { ...data, hasPrevious: view.findingsPages.length > 1 },
      { ...changes, hasPrevious: view.changesPages.length > 1 },
      {
        ...parts,
        drafting: view.drafting,
        turnPage,
        draft,
        analyze: (weeks) => {
          const to = Date.now()
          Object.assign(view, { drafting: null, findingsPages: [null] })
          run({ action: 'analyze', from: to - weeks * WEEK_MS, to }, { focus: 'analyze' })
        },
        setWeekly: (on) => run({ action: 'schedule', on }, { focus: 'improvement-weekly' }),
        recordFamily: (issueKeys) =>
          run({ action: 'record-family', issueKeys }, { focus: 'family-issues' }),
        withdrawFamily: (familyId) =>
          run({ action: 'withdraw-family', familyId }, { focus: 'heading' }),
        startDrafting: (id) => navigate({ drafting: id }, 'draft-environment'),
        stopDrafting: () => navigate({ drafting: null }, `draft:${view.drafting}`),
        open: (proposalId) => navigate({ proposalId, drafting: null }, 'heading')
      }
    )
  }

  const back = () => navigate({ proposalId: null }, `proposal:${view.proposalId}`)

  const proposal = (data) =>
    proposalPage(data, {
      ...parts,
      back,
      openWork: (kind, id) => (kind === 'search' ? openSearch(id) : openExperiment(id)),
      act: (input) => run({ ...input, proposalId: data.id, expectedRevision: data.revision }),
      sayAmount: () => say(t('improvements.amountWrong'), true),
      sayWhy: () => say(t('improvements.whyNeeded'), true)
    })

  async function load() {
    const { proposalId, findingsPages, changesPages } = view
    if (proposalId) {
      const data = await call('proposals.read', { view: 'proposal', proposalId })
      return data.problem ? data : { nodes: () => proposal(data) }
    }
    const data = await call('proposals.read', { view: 'findings', cursor: findingsPages.at(-1) })
    if (data.problem || !data.canManage) {
      return data.problem ? data : { nodes: () => improvementCounts(data, parts) }
    }
    const changes = await call('proposals.read', { view: 'list', cursor: changesPages.at(-1) })
    return changes.problem ? changes : { nodes: () => findings(data, changes) }
  }

  /** Anything asked for later wins. Returns whether it drew what was asked for. */
  async function show(focus) {
    const current = (version += 1)
    const { section } = state
    const loaded = await load()
    if (current !== version || state.section !== section) {
      return false
    }
    if (loaded.problem) {
      complain(loaded)
      draw(
        view.proposalId
          ? [el('div', { class: 'actions' }, button('back', t('improvements.back'), back))]
          : [],
        focus
      )
      return false
    }
    say('')
    draw(loaded.nodes(), focus)
    return true
  }

  return { show, reset }
}
