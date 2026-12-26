import { button } from './datasets-view.js'
import { el } from './element.js'
import {
  tradeoffCount,
  tradeoffEntryResults,
  tradeoffList,
  tradeoffResults
} from './frontier-view.js'
import { panelRequests } from './panel-requests.js'

/**
 * The trade-offs, inside another section. `back()` leaves them, and `openExperiment(experimentId)`
 * opens the experiment behind a result. `show(focus)` draws them. `reset()` also drops an answer
 * that is still on its way, so call it when leaving. `reset({ frontierId })` opens one of them.
 */
export function frontierPanel({ back, openExperiment, ...parts }) {
  const { t, has, reasonText, language, values, state, say, draw, explain } = parts
  /** @type {{ frontierId: string | null, configuration: string | null, offset: number, withdrawing: { kind: string, subject: string, name: string } | null }} */
  const start = { frontierId: null, configuration: null, offset: 0, withdrawing: null }
  const view = { ...start }
  let version = 0
  let visit = 0
  const { call, complain, upload } = panelRequests({ t, has, state, say })

  async function handoffFromFile(file) {
    say(t('working'))
    const uploadId = await upload(file)
    if (uploadId) {
      await act({ action: 'handoff', uploadId }, 'heading')
    }
  }

  function reset(opened = {}) {
    version += 1
    visit += 1
    Object.assign(view, start, opened)
  }

  function navigate(changes, focus) {
    Object.assign(view, changes)
    show(focus).catch(explain)
  }

  function leave(next) {
    reset()
    next()
  }

  /** Something that can't be shown must still have a way out. */
  const leaveButton = () =>
    el(
      'div',
      { class: 'actions' },
      view.frontierId
        ? button('back', t('tradeoffs.all'), () => navigate({ ...start }, 'heading'))
        : button('back', t('tradeoffs.backToExperiments'), () => leave(back))
    )

  async function act(input, focus) {
    const current = visit
    say(t('working'))
    const result = await call('frontiers.act', { frontierId: view.frontierId, ...input })
    if (current !== visit) {
      return
    }
    if (result.problem) {
      complain(result)
      return
    }
    if (result.reasons) {
      say(result.reasons.map(reasonText).join(' '), true)
      return
    }
    view.withdrawing = null
    await show(focus)
    say(t('done'))
  }

  function confirmWithdrawal(note) {
    if (note === '' || !view.withdrawing) {
      say(t('tradeoffs.whyNeeded'), true)
      return
    }
    const { kind, subject } = view.withdrawing
    act({ action: 'withdraw', kind, subject, note }, 'heading').catch(explain)
  }

  function request() {
    const { frontierId, configuration, offset } = view
    if (!frontierId) {
      return { view: 'list' }
    }
    return configuration
      ? { view: 'entry', frontierId, configuration }
      : { view: 'frontier', frontierId, offset }
  }

  function results(data) {
    const { frontierId, configuration, offset, withdrawing } = view
    const context = { t, has, reasonText, language, values }
    if (configuration) {
      return tradeoffEntryResults(data, {
        ...context,
        openExperiment: (experimentId) => leave(() => openExperiment(experimentId)),
        back: () => navigate({ configuration: null }, `entry:${configuration}`)
      })
    }
    if (frontierId) {
      return tradeoffResults(data, withdrawing, {
        ...context,
        choose: (choice) =>
          void act({ action: 'name-candidate', digest: data.digest, choice }, 'heading').catch(
            explain
          ),
        withdraw: (wanted) => navigate({ withdrawing: wanted }, 'withdrawal-note'),
        handoff: (file) => void handoffFromFile(file).catch(explain),
        stopWithdrawing: () => navigate({ withdrawing: null }, 'heading'),
        confirmWithdrawal,
        openEntry: (wanted) => navigate({ configuration: wanted, withdrawing: null }, 'heading'),
        turnPage: (step) => navigate({ offset: Math.max(0, offset + step * data.pageSize) }),
        back: () => navigate({ ...start }, `tradeoff:${frontierId}`)
      })
    }
    const leaving = { ...context, back: () => leave(back) }
    return data.frontiers
      ? tradeoffList(data, {
          ...leaving,
          open: (wanted) => navigate({ ...start, frontierId: wanted }, 'heading')
        })
      : tradeoffCount(data, leaving)
  }

  /** Anything asked for later wins. */
  async function show(focus) {
    const current = (version += 1)
    const { section } = state
    const data = await call('frontiers.read', request())
    if (current !== version || state.section !== section) {
      return
    }
    if (data.problem) {
      complain(data)
      draw([leaveButton()], focus)
      return
    }
    say('')
    draw(results(data), focus)
  }

  return { show, reset }
}
