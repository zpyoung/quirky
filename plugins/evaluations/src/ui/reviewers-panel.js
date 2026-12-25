import { panelRequests } from './panel-requests.js'
import { decisionResults } from './reviewer-decision-view.js'
import { comparisonResults, reviewedCaseResults } from './reviewer-results-view.js'
import { reviewerCounts, reviewersResults } from './reviewers-view.js'

const LOOK_AGAIN_MS = 2000

/** The Reviewers section. It redraws only after an action or while reviews run. */
export function reviewersPanel({ t, has, language, values, state, say, draw, explain, openCase }) {
  /** @type {{ reviewId: string | null, taskId: string | null, deciding: boolean, offset: number, findingOffset: number }} */
  const start = { reviewId: null, taskId: null, deciding: false, offset: 0, findingOffset: 0 }
  const view = { ...start }
  let version = 0
  /** @type {string | null} */
  let following = null
  const pending = new Set()
  const { call, complain, upload } = panelRequests({ t, has, state, say })
  const isShown = (reviewId) => state.section === 'reviewers' && view.reviewId === reviewId

  function navigate(changes, focus) {
    Object.assign(view, changes)
    show(focus).catch(explain)
  }

  async function act(input, focus) {
    const { action, reviewId, groupId, sample, uploadId } = input
    const request = JSON.stringify([state.projectKey, action, reviewId, groupId, sample, uploadId])
    // A second press would only be told that the first one did it. Anything else is sent.
    if (pending.has(request)) {
      return
    }
    pending.add(request)
    try {
      say(t('working'))
      const result = await call('reviews.act', input)
      if (result.problem) {
        complain(result)
        return
      }
      if (result.reviewId) {
        Object.assign(view, start, { reviewId: result.reviewId })
      }
      await show(focus)
      say(t('done'))
    } finally {
      pending.delete(request)
    }
  }
  const begin = (input, focus) => void act(input, focus).catch(explain)

  async function addFromFile(file) {
    say(t('working'))
    const uploadId = await upload(file)
    if (uploadId) {
      await act({ action: 'add', uploadId }, 'heading')
    }
  }

  /** The worker also goes on by itself. This only makes it start now, and shows how far it is. */
  async function follow(reviewId) {
    if (following === reviewId) {
      return
    }
    following = reviewId
    const { projectKey } = state
    let done = -1
    try {
      while (isShown(reviewId) && projectKey === state.projectKey) {
        const result = await call('reviews.act', { action: 'continue', reviewId })
        if (!isShown(reviewId) || projectKey !== state.projectKey) {
          return
        }
        if (result.problem && result.problem !== 'tests_running') {
          complain(result)
          return
        }
        const { experiment, problem } = await call('reviews.read', {
          view: 'experiment',
          reviewId
        })
        if (problem || experiment.state !== 'approved') {
          break
        }
        if (experiment.done === done) {
          await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS))
        } else if (!view.taskId) {
          await show(undefined, false)
        }
        done = experiment.done
      }
    } finally {
      if (following === reviewId) {
        following = null
      }
    }
    if (isShown(reviewId) && projectKey === state.projectKey) {
      await show(undefined, false)
    }
  }

  function request() {
    const { reviewId, taskId, deciding, offset, findingOffset } = view
    if (!reviewId) {
      return { view: 'list' }
    }
    if (deciding) {
      return { view: 'undecided', reviewId }
    }
    return taskId
      ? { view: 'case', reviewId, taskId, offset: findingOffset }
      : { view: 'experiment', reviewId, offset }
  }

  function results(data) {
    const { reviewId, taskId, deciding, offset, findingOffset } = view
    const context = { t, has, language, values, say }
    if (deciding) {
      return decisionResults(data, {
        ...context,
        openCase,
        decide: (input) => begin({ action: 'decide', reviewId, ...input }, 'heading'),
        decideClaim: (input) => begin({ action: 'decide-claim', reviewId, ...input }, 'heading'),
        back: () => navigate({ deciding: false }, 'decide')
      })
    }
    if (taskId) {
      return reviewedCaseResults(data, {
        ...context,
        openCase,
        turnPage: (step) =>
          navigate({ findingOffset: Math.max(0, findingOffset + step * data.pageSize) }),
        back: () => navigate({ taskId: null }, `task:${taskId}`)
      })
    }
    if (reviewId) {
      return comparisonResults(data, {
        ...context,
        approve: () =>
          begin({ action: 'approve', reviewId, planDigest: data.experiment.planDigest }, 'heading'),
        stop: () => begin({ action: 'stop', reviewId }, 'heading'),
        decide: () => navigate({ deciding: true }, 'heading'),
        openTask: (wanted) => navigate({ taskId: wanted, findingOffset: 0 }, 'heading'),
        turnPage: (step) => navigate({ offset: Math.max(0, offset + step * data.pageSize) }),
        back: () => navigate({ ...start }, `review:${reviewId}`)
      })
    }
    return data.experiments
      ? reviewersResults(data, {
          ...context,
          addSample: (sample) => begin({ action: 'add-sample', sample }, 'heading'),
          addPlan: (file) => void addFromFile(file).catch(explain),
          open: (wanted) => navigate({ ...start, reviewId: wanted }, 'heading')
        })
      : reviewerCounts(data, { t })
  }

  /** Anything asked for later wins. */
  async function show(focus, mayFollow = true) {
    const current = (version += 1)
    const data = await call('reviews.read', request())
    if (current !== version || state.section !== 'reviewers') {
      return
    }
    if (data.problem) {
      complain(data)
      draw([], focus)
      return
    }
    say('')
    draw(results(data), focus)
    if (mayFollow && data.experiment?.state === 'approved') {
      follow(data.experiment.reviewId).catch(explain)
    }
  }

  return { show, reset: () => Object.assign(view, start) }
}
