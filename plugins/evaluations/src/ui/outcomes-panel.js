import { invoke } from '@quirky/plugin-sdk/panel'
import { issueOutcomeResults } from './issue-outcome-view.js'
import { loopsPanel } from './loops-panel.js'
import { newOperationId } from './outcome-fields.js'
import { objectionResults } from './objection-view.js'
import { outcomesResults } from './outcomes-view.js'
import { verificationResults } from './verification-view.js'

/** Midnight where the reader is, `days` after the chosen date. */
function dayStart(text, days = 0) {
  if (!text) {
    return null
  }
  const [year, month, day] = text.split('-').map(Number)
  return new Date(year, month - 1, day + days).getTime()
}

/** The Outcomes part of the panel. It redraws only after an action, so typed text is kept. */
export function outcomesPanel(parts) {
  const { t, has, language, values, state, say, draw, explain, openRun } = parts
  /** @type {{ issueKey: string | null, from: string, to: string, state: string, offset: number }} */
  const start = { issueKey: null, from: '', to: '', state: '', offset: 0 }
  const view = { ...start }
  const allChecks = {
    open: false,
    /** @type {string | null} */
    recordKey: null,
    from: '',
    to: '',
    revision: '',
    task: '',
    risk: '',
    state: '',
    offset: 0
  }
  /** What the page about checks and reviews shows, when it is open. */
  const checks = { ...allChecks }
  let version = 0
  const loops = {
    open: false,
    panel: loopsPanel({
      ...parts,
      back: () => navigateLoops(false, 'loops'),
      openIssue: (issueKey) => {
        view.issueKey = issueKey
        navigateLoops(false, 'heading')
      }
    })
  }

  const call = (command, input) => invoke(command, { projectKey: state.projectKey, ...input })

  function navigate(changes, focus) {
    Object.assign(view, changes)
    show(focus).catch(explain)
  }
  function navigateChecks(changes, focus) {
    Object.assign(checks, changes)
    show(focus).catch(explain)
  }

  function navigateLoops(open, focus) {
    // drops an answer that is still on its way to the page being left
    version += 1
    loops.panel.reset()
    loops.open = open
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
    language,
    values,
    openRun,
    act: (input) => void act(input).catch(explain)
  }

  async function showChecks(focus) {
    const current = (version += 1)
    const { recordKey } = checks
    const data = await call(
      'outcomes.read',
      recordKey
        ? { view: 'objection', recordKey }
        : {
            view: 'verification',
            from: dayStart(checks.from),
            to: dayStart(checks.to, 1),
            definitionKey: checks.revision || null,
            taskClass: checks.task || null,
            risk: checks.risk || null,
            state: checks.state || null,
            offset: checks.offset
          }
    )
    if (current !== version || state.section !== 'outcomes') {
      return
    }
    say('')
    draw(
      recordKey
        ? objectionResults(data, {
            ...context,
            operationId: newOperationId(),
            back: () => navigateChecks({ recordKey: null }, `objection:${recordKey}`)
          })
        : verificationResults(data, {
            ...context,
            filter: checks,
            setFilter: (changes) =>
              navigateChecks(
                { offset: 0, ...changes },
                'offset' in changes ? 'heading' : undefined
              ),
            openObjection: (key) => navigateChecks({ recordKey: key }, 'heading'),
            back: () => navigateChecks({ open: false }, 'checks')
          }),
      focus
    )
  }

  async function show(focus) {
    if (checks.open) {
      return showChecks(focus)
    }
    if (loops.open) {
      return loops.panel.show(focus)
    }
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
            openIssue: (key) => navigate({ issueKey: key }, 'heading'),
            openChecks: () =>
              navigateChecks({ open: true, from: view.from, to: view.to }, 'heading'),
            openLoops: () => navigateLoops(true, 'heading')
          }),
      focus
    )
  }

  return {
    show,
    refresh: async () => {
      await (loops.open ? loops.panel.readNow() : sync())
      await show()
    },
    reset: () => {
      Object.assign(view, start)
      Object.assign(checks, allChecks)
      loops.open = false
      loops.panel.reset()
    }
  }
}
