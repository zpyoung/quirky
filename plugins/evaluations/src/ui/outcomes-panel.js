import { invoke } from '@quirky/plugin-sdk/panel'
import { issueOutcomeResults } from './issue-outcome-view.js'
import { newOperationId } from './outcome-fields.js'
import { outcomesResults } from './outcomes-view.js'

/** Midnight where the reader is, `days` after the chosen date. */
function dayStart(text, days = 0) {
  if (!text) {
    return null
  }
  const [year, month, day] = text.split('-').map(Number)
  return new Date(year, month - 1, day + days).getTime()
}

/** The Outcomes part of the panel. It redraws only after an action, so typed text is kept. */
export function outcomesPanel({ t, has, values, state, say, draw, explain, openRun }) {
  const start = { issueKey: null, from: '', to: '', state: '', offset: 0 }
  const view = { ...start }
  let version = 0

  const call = (command, input) => invoke(command, { projectKey: state.projectKey, ...input })

  function navigate(changes, focus) {
    Object.assign(view, changes)
    show(focus).catch(explain)
  }

  /** Reads the runs now, so the first issues don't wait for the plugin's own job. */
  const sync = () => call('panel.sync', {})

  async function act(input, focus) {
    say(t('working'))
    const { problem, detail, issueKey } = await call('outcomes.act', input)
    if (problem) {
      const key = `outcomes.problem.${problem}`
      const text = has(key) ? t(key) : t('problem.other', { reason: problem })
      say(detail ? `${text} ${detail}` : text, true)
      return
    }
    if (input.action === 'rule' || input.on) {
      await sync()
    }
    if (issueKey) {
      Object.assign(view, { issueKey })
    }
    await show(focus ?? 'heading')
    say(t('done'))
  }
  const context = {
    t,
    has,
    values,
    openRun,
    act: (input) => void act(input).catch(explain)
  }

  async function show(focus) {
    const current = (version += 1)
    const { issueKey } = view
    const data = await call(
      'outcomes.read',
      issueKey
        ? { view: 'issue', issueKey }
        : {
            view: 'report',
            from: dayStart(view.from),
            to: dayStart(view.to, 1),
            state: view.state || null,
            offset: view.offset
          }
    )
    if (current !== version || state.section !== 'outcomes') {
      return
    }
    say('')
    draw(
      issueKey
        ? issueOutcomeResults(data, {
            ...context,
            operationId: newOperationId(),
            back: () => navigate({ issueKey: null }, `issue:${issueKey}`)
          })
        : outcomesResults(data, {
            ...context,
            period: view,
            state: view.state,
            setPeriod: (from, to) => navigate({ from, to, offset: 0 }),
            setState: (name) => navigate({ state: name, offset: 0 }),
            page: (offset) => navigate({ offset: Math.max(0, offset) }, 'heading'),
            openIssue: (key) => navigate({ issueKey: key }, 'heading')
          }),
      focus
    )
  }

  return {
    show,
    refresh: async () => {
      await sync()
      await show()
    },
    reset: () => {
      Object.assign(view, start)
    }
  }
}
