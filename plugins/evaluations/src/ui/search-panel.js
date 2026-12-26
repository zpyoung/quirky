import { copyText } from '@quirky/plugin-sdk/copy-text'
import { attemptFolderWork } from './attempt-folder-work.js'
import { button } from './datasets-view.js'
import { el } from './element.js'
import { panelRequests } from './panel-requests.js'
import { searchCounts, searchList, searchPage } from './search-view.js'
import { workFollower } from './work-follower.js'

/**
 * The searches, inside the Experiments section. `back()` leaves them. `show(focus)` draws them, and
 * `reset()` also drops an answer that is still on its way, so call it when leaving.
 */
export function searchPanel({ back, ...parts }) {
  const { t, state, say, draw, explain } = parts
  /** @type {{ searchId: string | null, inFolders: boolean, offset: number }} */
  const start = { searchId: null, inFolders: false, offset: 0 }
  const view = { ...start }
  let version = 0
  let visit = 0
  /** Why a file was refused. */
  let refusal = []
  const requests = panelRequests(parts)
  const { call, complain, upload, readText } = requests
  const follow = workFollower(requests)

  function reset(opened = {}) {
    version += 1
    visit += 1
    refusal = []
    Object.assign(view, start, opened)
  }

  function navigate(changes, focus) {
    visit += 1
    refusal = []
    Object.assign(view, changes)
    show(focus).catch(explain)
  }

  function leave() {
    reset()
    back()
  }

  const folderWork = attemptFolderWork({
    ...parts,
    ...requests,
    commands: { read: 'searches.read', act: 'searches.act' },
    owner: () => ({ searchId: view.searchId }),
    goTo: (inFolders, focus) => {
      view.inFolders = inFolders
      return show(focus)
    }
  })

  async function act(input, focus = 'heading') {
    const current = visit
    say(t('working'))
    const result = await call('searches.act', input)
    if (current !== visit) {
      return
    }
    if (result.problem) {
      complain(result)
      return
    }
    refusal = result.reasons ?? []
    if (result.searchId !== undefined) {
      view.searchId = result.searchId
    }
    await show(focus)
    say(refusal.length > 0 ? '' : t('done'))
  }
  const begin = (input, focus) => void act(input, focus).catch(explain)

  async function sendFile(file, input) {
    const current = visit
    say(t('working'))
    const uploadId = await upload(file)
    if (uploadId && current === visit) {
      await act({ ...input, uploadId })
    }
  }

  async function copy(input) {
    const current = visit
    say(t('working'))
    const text = await readText('searches.read', { searchId: view.searchId, ...input })
    if (text === null || current !== visit) {
      return
    }
    const isCopied = copyText(text)
    say(t(isCopied ? 'searches.copied' : 'searches.notCopied'), !isCopied)
  }
  const beginCopy = (input) => void copy(input).catch(explain)

  function followTests(searchId) {
    const current = visit
    follow(searchId, {
      command: 'searches.act',
      input: { action: 'continue', searchId },
      look: () => call('searches.read', { view: 'search', searchId, offset: view.offset }),
      isCurrent: () => current === visit && !view.inFolders,
      isWorking: ({ search }) => search.state === 'testing',
      seen: ({ search, progress, foldersElsewhere }) => [search, progress, foldersElsewhere],
      redraw: () => show(undefined, false)
    }).catch(explain)
  }

  function request() {
    const { searchId, inFolders, offset } = view
    if (!searchId) {
      return { view: 'list' }
    }
    return inFolders ? { view: 'folders', searchId } : { view: 'search', searchId, offset }
  }

  function folderData({ search, ...data }) {
    const { name, check } = search
    return {
      ...data,
      experiment: {
        name,
        state: search.state,
        attempts: check?.attempts ?? 0,
        done: check?.done ?? 0,
        isUnreplayable: false
      }
    }
  }

  function results(data) {
    const { searchId, inFolders } = view
    if (inFolders) {
      return folderWork.page(folderData(data), {
        back: () => navigate({ inFolders: false }, 'heading'),
        backText: t('searches.backToSearch')
      })
    }
    if (searchId) {
      const only = (action) => () => begin({ action, searchId })
      return searchPage(data, refusal, {
        ...parts,
        start: (shownDigest) => begin({ action: 'start', searchId, shownDigest }),
        remove: only('remove'),
        openFolders: folderWork.open,
        showFolders: () => navigate({ inFolders: true }, 'heading'),
        scoreAvailable: only('score-available'),
        stop: only('stop'),
        freeze: (shownDigest) => begin({ action: 'freeze-shortlist', searchId, shownDigest }),
        approveOptimizer: (choice) => begin({ action: 'approve-optimizer', searchId, ...choice }),
        disableOptimizer: only('disable-optimizer'),
        copyBrief: () => beginCopy({ view: 'brief' }),
        copyShortlist: () => beginCopy({ view: 'shortlist' }),
        copySetup: (attemptId) => beginCopy({ view: 'setup', attemptId }),
        addDraft: (file, attemptId) =>
          void sendFile(file, { action: 'add-draft', searchId, attemptId }).catch(explain),
        turnPage: (step) =>
          navigate({ offset: Math.max(0, view.offset + step * data.progress.pageSize) }),
        back: () => navigate({ ...start }, `search:${searchId}`)
      })
    }
    return data.searches
      ? searchList(data, refusal, {
          ...parts,
          back: leave,
          create: (file) => void sendFile(file, { action: 'create' }).catch(explain),
          open: (wanted) => navigate({ ...start, searchId: wanted }, 'heading')
        })
      : searchCounts(data, { ...parts, back: leave })
  }

  /** Something that can't be shown must still have a way out. */
  const leaveButton = () =>
    el(
      'div',
      { class: 'actions' },
      view.searchId
        ? button('back', t('searches.back'), () => navigate({ ...start }, 'heading'))
        : button('back', t('experiments.back'), leave)
    )

  /** Anything asked for later wins. */
  async function show(focus, mayFollow = true) {
    const current = (version += 1)
    const { section } = state
    const data = await call('searches.read', request())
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
    if (mayFollow && !view.inFolders && data.search?.state === 'testing') {
      followTests(data.search.searchId)
    }
  }

  return { show, reset }
}
