import { button } from './datasets-view.js'
import { el } from './element.js'
import { loopCounts, loopList, loopPage } from './loop-outcome-view.js'
import { panelRequests } from './panel-requests.js'

/**
 * The loops, inside Outcomes. `back()` leaves them, and `openIssue(issueKey)` opens the issue that
 * shows what became of a loop's work. `show(focus)` draws them, only after an action. `reset()`
 * also drops an answer that is still on its way.
 */
export function loopsPanel({ back, openIssue, ...parts }) {
  const { t, has, reasonText, language, values, state, say, draw, explain } = parts
  /** @type {{ loopId: string | null, offset: number }} */
  const start = { loopId: null, offset: 0 }
  const view = { ...start }
  let version = 0
  let visit = 0
  const { call, complain } = panelRequests(parts)

  function reset() {
    version += 1
    visit += 1
    Object.assign(view, start)
  }

  async function actPaired(input) {
    const current = visit
    say(t('working'))
    const result = await call('loops.act', input)
    if (current !== visit) {
      return null
    }
    if (result?.problem) {
      refuse(result)
      return null
    }
    if (Array.isArray(result?.reasons) && result.reasons.length > 0) {
      say(result.reasons.map(({ code }) => reasonText({ code })).join(', '), true)
      return null
    }
    await show('heading')
    say(t('done'))
    return result
  }
  function navigate(changes, focus) {
    Object.assign(view, changes)
    show(focus).catch(explain)
  }
  function leave(next) {
    reset()
    next()
  }

  function refuse(result) {
    const key = `outcomes.problem.${result.problem}`
    if (has(key)) {
      say(`${t(key)} ${result.detail ?? ''}`.trim(), true)
    } else {
      complain(result)
    }
  }

  async function act(input, focus) {
    const current = visit
    say(t('working'))
    const result = await call('loops.act', input)
    if (current !== visit) {
      return
    }
    if (result.problem) {
      refuse(result)
      return
    }
    if (Array.isArray(result.reasons) && result.reasons.length > 0) {
      say(result.reasons.map(({ code }) => reasonText({ code })).join(', '), true)
      return
    }
    await show(focus)
    say(t('done'))
  }

  function results(data) {
    const context = { t, has, reasonText, language, values }
    const { loopId, offset } = view
    if (loopId) {
      return loopPage(data, {
        ...context,
        back: () => navigate({ loopId: null }, `loop:${loopId}`),
        openIssue: (issueKey) => leave(() => openIssue(issueKey)),
        link: (issue, note) =>
          void act({ action: 'link', loopId, issue, note }, 'heading').catch(explain)
      })
    }
    const leaving = { ...context, back: () => leave(back) }
    return data.loops
      ? loopList(data, {
          ...leaving,
          open: (wanted) => navigate({ loopId: wanted }, 'heading'),
          turnPage: (step) =>
            navigate({ offset: Math.max(0, offset + step * data.pageSize) }, 'heading'),
          readNow: () => void act({ action: 'read-now' }, 'read-now').catch(explain),
          recommend: (conditions) =>
            void act({ action: 'recommend-policy', conditions }, 'heading').catch(explain),
          withdrawPolicy: (policyDigest, conditions) =>
            void act({ action: 'withdraw-policy', policyDigest, conditions }, 'heading').catch(
              explain
            ),
          keepPolicy: (policyDigest, conditions) =>
            void act({ action: 'set-policy-choice', policyDigest, conditions }, 'heading').catch(
              explain
            ),
          clearPolicy: (conditions) =>
            void act(
              { action: 'set-policy-choice', policyDigest: null, conditions },
              'heading'
            ).catch(explain),
          prepareCandidate: (input) =>
            void act({ action: 'prepare-loop-candidate', ...input }, 'heading').catch(explain),
          invalidInput: () => say(t('loops.prepRequired'), true),
          startPairedRun: (candidateDigest) =>
            void actPaired({ action: 'start-loop-paired-run', candidateDigest }).catch(explain),
          openPairedAttempt: (runId) =>
            actPaired({ action: 'open-loop-attempt', runId }).catch(explain),
          takePairedAttempt: (runId, workspaceId, statement) =>
            void actPaired({ action: 'take-loop-attempt', runId, workspaceId, ...statement }).catch(
              explain
            ),
          abandonPairedAttempt: (runId, workspaceId) =>
            void actPaired({ action: 'abandon-loop-attempt', runId, workspaceId }).catch(explain),
          abandonPairedRun: (runId) =>
            void actPaired({ action: 'abandon-loop-paired-run', runId }).catch(explain),
          scorePairedRun: (runId) =>
            void actPaired({ action: 'score-loop-paired-run', runId }).catch(explain),
          derivePairedRun: (runId) =>
            void actPaired({ action: 'derive-loop-comparison', runId }).catch(explain)
        })
      : loopCounts(data, leaving)
  }

  /** Anything asked for later wins. */
  async function show(focus) {
    const current = (version += 1)
    const { section } = state
    const { loopId, offset } = view
    const data = await call(
      'loops.read',
      loopId ? { view: 'loop', loopId } : { view: 'list', offset }
    )
    if (current !== version || state.section !== section) {
      return
    }
    if (data.problem) {
      refuse(data)
      draw(
        [
          el(
            'div',
            { class: 'actions' },
            loopId
              ? button('back', t('loops.back'), () => navigate({ loopId: null }, 'heading'))
              : button('back', t('outcomes.back'), () => leave(back))
          )
        ],
        focus
      )
      return
    }
    say('')
    draw(results(data), focus)
  }

  return { show, reset, readNow: () => call('loops.act', { action: 'read-now' }) }
}
