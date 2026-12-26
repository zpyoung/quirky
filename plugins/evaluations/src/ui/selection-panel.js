import { button } from './datasets-view.js'
import { el } from './element.js'
import { selectionCount, selectionPage } from './selection-view.js'
import { panelRequests } from './panel-requests.js'

/**
 * Selection rules and recommendations, inside Experiments. `back()` leaves them. Recommending
 * only ever recommends: nothing here applies a route or changes a live selection.
 */
export function selectionPanel({ back, ...parts }) {
  const { t, has, reasonText, language, values, state, say, draw, explain } = parts
  const start = {}
  const view = { ...start }
  let version = 0
  let visit = 0
  let refusal = []
  let lastRecommendation = null
  const requests = panelRequests(parts)
  const { call, complain, upload } = requests

  function reset(opened = {}) {
    version += 1
    visit += 1
    refusal = []
    lastRecommendation = null
    Object.assign(view, start, opened)
  }

  function leave(next) {
    reset()
    next()
  }

  const leaveButton = () =>
    el(
      'div',
      { class: 'actions' },
      button('back', t('experiments.backToExperiments'), () => leave(back))
    )

  async function act(input, focus) {
    const current = visit
    say(t('working'))
    const result = await call('selection.act', input)
    if (current !== visit) {
      return
    }
    if (result.problem) {
      complain(result)
      return
    }
    refusal = result.reasons ?? []
    if (result.recommendation) {
      lastRecommendation = result.recommendation
    }
    await show(focus)
    say(refusal.length > 0 ? '' : t('done'))
  }
  const begin = (input, focus) => void act(input, focus).catch(explain)

  async function addFromFile(file) {
    say(t('working'))
    const uploadId = await upload(file)
    if (uploadId) {
      await act({ action: 'add', uploadId }, 'heading')
    }
  }

  function results(data) {
    const context = { t, has, reasonText, language, values }
    return data.rules
      ? selectionPage(
          {
            ...data,
            projectKey: state.projectKey,
            lastRecommendation: lastRecommendation ?? data.recommendations?.[0] ?? null
          },
          refusal,
          {
            ...context,
            back: () => leave(back),
            addRule: (file) => void addFromFile(file).catch(explain),
            setEnabled: (isEnabled) => begin({ action: 'set-enabled', isEnabled }, 'heading'),
            recommend: (input) => begin({ action: 'recommend', ...input }, 'heading')
          }
        )
      : selectionCount(data, { ...context, back: () => leave(back) })
  }

  /** Anything asked for later wins. */
  async function show(focus) {
    const current = (version += 1)
    const { section } = state
    const data = await call('selection.read', { view: 'list' })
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
