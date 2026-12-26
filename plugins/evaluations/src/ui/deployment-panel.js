import { button } from './datasets-view.js'
import { el } from './element.js'
import { deploymentCount, deploymentDetail, deploymentList } from './deployment-view.js'
import { panelRequests } from './panel-requests.js'

const PAGE_SIZE = 20

/**
 * Deployments, inside Experiments. `back()` leaves them. `reset({ deploymentId })` opens one.
 */
export function deploymentPanel({ back, ...parts }) {
  const { t, has, reasonText, language, values, state, say, draw, explain } = parts
  const start = { deploymentId: null, offset: 0 }
  const view = { ...start }
  let version = 0
  let visit = 0
  const requests = panelRequests(parts)
  const { call, complain, upload } = requests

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

  const leaveButton = () =>
    el(
      'div',
      { class: 'actions' },
      view.deploymentId
        ? button('back', t('deployments.all'), () => navigate({ ...start }, 'heading'))
        : button('back', t('experiments.backToExperiments'), () => leave(back))
    )

  async function act(input, focus) {
    const current = visit
    say(t('working'))
    const result = await call('deployments.act', {
      ...(view.deploymentId ? { deploymentId: view.deploymentId } : {}),
      ...input
    })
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
    await show(focus)
    say(t('done'))
  }

  async function addFromFile(file) {
    say(t('working'))
    const uploadId = await upload(file)
    if (uploadId) {
      await act({ action: 'add', uploadId }, 'heading')
    }
  }

  function request() {
    const { deploymentId, offset } = view
    return deploymentId ? { view: 'deployment', deploymentId, offset } : { view: 'list' }
  }

  function results(data) {
    const context = { t, has, reasonText, language, values }
    if (view.deploymentId) {
      return deploymentDetail(data, {
        ...context,
        back: () => navigate({ ...start }, 'heading'),
        qualify: (verdictId) =>
          void act({ action: 'qualify', verdictId }, 'heading').catch(explain),
        approveLive: () => void act({ action: 'approve-live' }, 'heading').catch(explain),
        rollback: () => void act({ action: 'rollback' }, 'heading').catch(explain),
        stop: () => void act({ action: 'stop' }, 'heading').catch(explain),
        assign: (unitId) =>
          void act(
            { action: 'assign', unitId, providersDigest: data.providersDigest ?? null },
            'heading'
          ).catch(explain),
        recordOutcome: ({ unitId, kind, costMicros }) => {
          if (kind === null) {
            say(t('deployments.outcomeNeeded'), true)
            return
          }
          void act({ action: 'record-outcome', unitId, kind, costMicros }, 'heading').catch(explain)
        },
        turnPage: (step) =>
          navigate({ offset: Math.max(0, view.offset + step * PAGE_SIZE) }, 'heading')
      })
    }
    const leaving = { ...context, back: () => leave(back) }
    return data.deployments
      ? deploymentList(data, {
          ...leaving,
          addPlan: (file) => void addFromFile(file).catch(explain),
          open: (deploymentId) => navigate({ ...start, deploymentId }, 'heading')
        })
      : deploymentCount(data, leaving)
  }

  /** Anything asked for later wins. */
  async function show(focus) {
    const current = (version += 1)
    const { section } = state
    const data = await call('deployments.read', request())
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
