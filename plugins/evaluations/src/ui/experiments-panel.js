import { attemptFolderWork } from './attempt-folder-work.js'
import { button } from './datasets-view.js'
import { deploymentPanel } from './deployment-panel.js'
import { experimentCounts, experimentList, experimentPage } from './experiment-view.js'
import { frontierPanel } from './frontier-panel.js'
import { panelRequests } from './panel-requests.js'
import { searchPanel } from './search-panel.js'
import { selectionPanel } from './selection-panel.js'
import { workFollower } from './work-follower.js'

/**
 * The Experiments section. It redraws only after an action or while hidden tests run. A folder's
 * page never follows anything, because someone may be typing there.
 */
export function experimentsPanel(parts) {
  const { t, state, say, draw, explain } = parts
  /** @type {{ experimentId: string | null, inFolders: boolean, inside: string | null }} */
  const start = { experimentId: null, inFolders: false, inside: null }
  const view = { ...start }
  let version = 0
  /** @type {{ code: string, subject: string | null }[]} */
  let refusal = []
  /** Editable payback projection assumptions, sent with every list read once set. */
  let assumed = {}
  const requests = panelRequests(parts)
  const { call, complain, upload } = requests
  const follow = workFollower(requests)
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
    tradeoffs: frontierPanel({ ...parts, back: backFrom('tradeoffs'), openExperiment }),
    searches: searchPanel({ ...parts, back: backFrom('searches') }),
    deployments: deploymentPanel({ ...parts, back: backFrom('deployments') }),
    selection: selectionPanel({ ...parts, back: backFrom('selection') })
  }
  const folderWork = attemptFolderWork({
    ...parts,
    ...requests,
    commands: { read: 'experiments.read', act: 'experiments.act' },
    owner: () => ({ experimentId: view.experimentId }),
    goTo: (inFolders, focus) => {
      view.inFolders = inFolders
      return show(focus)
    }
  })
  function openInside(name, opened) {
    insides[name].reset(opened)
    navigate({ ...start, inside: name }, 'heading')
  }

  async function act(input, focus = 'heading') {
    say(t('working'))
    const result = await call('experiments.act', input)
    if (result.problem) {
      complain(result)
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

  function followTests(experimentId) {
    const { projectKey } = state
    follow(experimentId, {
      command: 'experiments.act',
      input: { action: 'continue', experimentId },
      look: () => call('experiments.read', { view: 'experiment', experimentId }),
      isCurrent: () => isShown(experimentId) && projectKey === state.projectKey,
      isWorking: ({ experiment }) => experiment.state === 'testing',
      seen: ({ experiment, foldersElsewhere }) => [experiment, foldersElsewhere],
      redraw: () => show(undefined, false)
    }).catch(explain)
  }

  function request() {
    const { experimentId, inFolders } = view
    return experimentId
      ? { view: inFolders ? 'folders' : 'experiment', experimentId }
      : { view: 'list', ...assumed }
  }

  function results(data) {
    const { experimentId, inFolders } = view
    if (inFolders) {
      return folderWork.page(data, {
        back: () => navigate({ inFolders: false }, 'heading'),
        backText: t('experiments.backToExperiment')
      })
    }
    if (experimentId) {
      const only = (action) => () => begin({ action, experimentId })
      return experimentPage(data, {
        ...parts,
        refusal,
        approve: (shownDigest) => begin({ action: 'approve', experimentId, shownDigest }),
        approveMeasured: ({ agent, model, effort }) =>
          begin({ action: 'approve-measured', experimentId, agent, model, effort }),
        disableMeasured: only('disable-measured'),
        openFolders: folderWork.open,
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
          setAssumptions: (next) => {
            assumed = next
            void show('payback-volume')
          },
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
      followTests(data.experiment.experimentId)
    }
  }

  return {
    show,
    /** @param {{ experimentId?: string, searchId?: string }} [opened] */
    reset({ searchId, ...opened } = {}) {
      Object.assign(view, start, opened, searchId ? { inside: 'searches' } : {})
      insides.tradeoffs.reset()
      insides.searches.reset(searchId ? { searchId } : {})
      insides.deployments.reset()
      insides.selection.reset()
      refusal = []
    }
  }
}
