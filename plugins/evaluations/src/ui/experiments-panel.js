import { emptyStatement, folderList, foldersPage, statementOf } from './attempt-folders-view.js'
import { copyText } from './copy-text.js'
import { button } from './datasets-view.js'
import { experimentCounts, experimentList, experimentPage } from './experiment-view.js'
import { frontierPanel } from './frontier-panel.js'
import { panelRequests } from './panel-requests.js'

const LOOK_AGAIN_MS = 2000

/**
 * The Experiments section. It redraws only after an action or while hidden tests run. A folder's
 * page never follows anything, because someone may be typing there.
 */
export function experimentsPanel(parts) {
  const { t, state, say, draw, explain } = parts
  /** @type {{ experimentId: string | null, inFolders: boolean, inside: string | null }} */
  const start = { experimentId: null, inFolders: false, inside: null }
  const view = { ...start }
  /** @type {Map<string, ReturnType<typeof emptyStatement>>} */
  const drafts = new Map()
  /** @type {Map<string, string>} */
  const tasks = new Map()
  let version = 0
  /** @type {{ code: string, subject: string | null }[]} */
  let refusal = []
  /** @type {string | null} */
  let following = null
  const { call, complain, upload } = panelRequests(parts)
  const isShown = (experimentId) =>
    state.section === 'experiments' &&
    view.experimentId === experimentId &&
    !view.inFolders &&
    !view.inside

  function navigate(changes, focus) {
    refusal = []
    Object.assign(view, changes)
    show(focus).catch(explain)
  }

  const openExperiment = (experimentId) => navigate({ ...start, experimentId }, 'heading')
  const backFrom = (name) => () => navigate({ ...start }, name)
  /** Each opens from a button beside the list. Its key is also the key of the button's text. */
  const insides = {
    tradeoffs: frontierPanel({ ...parts, back: backFrom('tradeoffs'), openExperiment })
    // Place for the panel of searches.
  }
  function openInside(name, opened) {
    insides[name].reset(opened)
    navigate({ ...start, inside: name }, 'heading')
  }

  /** Returns null once it has explained why the worker refused. */
  async function ask(input) {
    say(t('working'))
    const result = await call('experiments.act', input)
    if (result.problem) {
      complain(result)
      return null
    }
    return result
  }

  async function act(input, focus = 'heading') {
    const result = await ask(input)
    if (!result) {
      return
    }
    refusal = result.reasons ?? []
    if (result.experimentId !== undefined) {
      view.experimentId = result.experimentId
    }
    await show(focus)
    say(refusal.length > 0 ? '' : t('done'))
  }
  const begin = (input, focus) => void act(input, focus).catch(explain)

  async function addFromFile(file) {
    say(t('working'))
    const uploadId = await upload(file)
    if (uploadId) {
      await act({ action: 'add', uploadId })
    }
  }

  async function openFolders() {
    const { experimentId } = view
    say(t('working'))
    const result = await call('experiments.act', { action: 'open-folders', experimentId })
    // Some may be open even after a refusal.
    view.inFolders = true
    await show('heading')
    if (result.problem) {
      complain(result)
    } else {
      say(t('done'))
    }
  }

  async function loadTask(workspaceId) {
    let text = ''
    /** @type {number | null} */
    let offset = 0
    while (offset !== null) {
      const part = await call('experiments.read', { view: 'task', workspaceId, offset })
      if (part.problem) {
        complain(part)
        return false
      }
      text += part.text
      offset = part.nextOffset
    }
    tasks.set(workspaceId, text)
    return true
  }

  async function copyList(data) {
    for (const { workspaceId, path, isWholeTask } of data.folders) {
      if (path !== null && !isWholeTask && !tasks.has(workspaceId)) {
        if (!(await loadTask(workspaceId))) {
          return
        }
      }
    }
    const isCopied = copyText(folderList(data, { t, wholeTask: (id) => tasks.get(id) }))
    say(t(isCopied ? 'experiments.copied' : 'experiments.notCopied'), !isCopied)
  }

  async function takeResults(data) {
    const done = data.folders.filter(
      ({ workspaceId, path }) => path !== null && drafts.get(workspaceId)?.isDone
    )
    if (done.length === 0) {
      say(t('experiments.nothingDone'), true)
      return
    }
    const results = []
    for (const { workspaceId, number } of done) {
      const { statement, problem } = statementOf(workspaceId, drafts.get(workspaceId), data)
      if (problem) {
        say(t(problem, { number }), true)
        return
      }
      results.push(statement)
    }
    const { experimentId } = view
    const result = await ask({ action: 'take-results', experimentId, results })
    if (!result) {
      return
    }
    if (result.refused.length === 0) {
      const isLast = done.length === data.folders.length
      view.inFolders = !isLast
      await show('heading')
      say(t('experiments.taken', { count: result.taken }))
      return
    }
    await show('heading')
    // One line can explain only one of them. The others are still in the list.
    complain(result.refused[0])
  }

  /** The worker also goes on by itself. This only makes it start now, and shows how far it is. */
  async function follow(experimentId) {
    if (following === experimentId) {
      return
    }
    following = experimentId
    const { projectKey } = state
    const isCurrent = () => isShown(experimentId) && projectKey === state.projectKey
    try {
      let seen = ''
      while (isCurrent()) {
        const result = await call('experiments.act', { action: 'continue', experimentId })
        if (!isCurrent()) {
          return
        }
        if (result.problem) {
          complain(result)
          return
        }
        const data = await call('experiments.read', { view: 'experiment', experimentId })
        if (!isCurrent()) {
          return
        }
        const now = JSON.stringify([data.problem, data.experiment, data.foldersElsewhere])
        if (now !== seen) {
          await show(undefined, false)
        }
        if (data.problem || data.experiment.state !== 'testing') {
          return
        }
        seen = now
        await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS))
      }
    } finally {
      if (following === experimentId) {
        following = null
      }
    }
  }

  function request() {
    const { experimentId, inFolders } = view
    return experimentId
      ? { view: inFolders ? 'folders' : 'experiment', experimentId }
      : { view: 'list' }
  }

  function draftOf(workspaceId) {
    const draft = drafts.get(workspaceId) ?? emptyStatement()
    drafts.set(workspaceId, draft)
    return draft
  }

  function results(data) {
    const { experimentId, inFolders } = view
    if (inFolders) {
      return foldersPage(data, {
        ...parts,
        draftOf,
        wholeTask: (workspaceId) => tasks.get(workspaceId),
        showTask: (workspaceId) =>
          void loadTask(workspaceId)
            .then((isLoaded) => (isLoaded ? show(`close:${workspaceId}`) : undefined))
            .catch(explain),
        openFolders: () => void openFolders().catch(explain),
        copyList: () => void copyList(data).catch(explain),
        take: () => void takeResults(data).catch(explain),
        closeFolder: (workspaceId) => begin({ action: 'close-folder', workspaceId }),
        back: () => navigate({ inFolders: false }, 'heading')
      })
    }
    if (experimentId) {
      const only = (action) => () => begin({ action, experimentId })
      return experimentPage(data, {
        ...parts,
        approve: (shownDigest) => begin({ action: 'approve', experimentId, shownDigest }),
        openFolders: () => void openFolders().catch(explain),
        showFolders: () => navigate({ inFolders: true }, 'heading'),
        scoreAvailable: only('score-available'),
        cancel: only('cancel'),
        remove: only('remove'),
        openTradeoffs: (frontierId) => openInside('tradeoffs', { frontierId }),
        back: () => navigate({ ...start }, `experiment:${experimentId}`)
      })
    }
    const links = Object.keys(insides).map((name) => button(name, t(name), () => openInside(name)))
    return data.experiments
      ? experimentList(data, refusal, {
          ...parts,
          addSample: () => begin({ action: 'add-sample' }),
          addPlan: (file) => void addFromFile(file).catch(explain),
          open: openExperiment,
          links
        })
      : experimentCounts(data, { ...parts, links })
  }

  /** Anything asked for later wins. */
  async function show(focus, mayFollow = true) {
    const current = (version += 1)
    if (view.inside) {
      await insides[view.inside].show(focus)
      return
    }
    const data = await call('experiments.read', request())
    if (current !== version || state.section !== 'experiments') {
      return
    }
    if (data.problem) {
      complain(data)
      draw([], focus)
      return
    }
    say('')
    draw(results(data), focus)
    if (mayFollow && !view.inFolders && data.experiment?.state === 'testing') {
      follow(data.experiment.experimentId).catch(explain)
    }
  }

  return {
    show,
    reset(opened) {
      Object.assign(view, start, opened)
      Object.values(insides).forEach((inside) => inside.reset())
      refusal = []
    }
  }
}
