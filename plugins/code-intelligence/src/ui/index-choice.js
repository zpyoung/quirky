import { element } from './panel-element.js'

const REFUSALS = {
  quota_exceeded:
    'This workspace is too large to index here. Ask an agent to index one folder of it.',
  peer_unsupported: 'This workspace is on another computer, so it can only be indexed there.',
  refresh_in_progress: 'This index is already being built.',
  no_revisions: 'This workspace has no commits. Choose its working files.'
}
const FAILED = "Couldn't build the index. Try again."

const keyOf = ({ workspaceId, tree, baseCommit = null, within = null }) =>
  JSON.stringify([workspaceId, tree, tree === 'base' ? baseCommit : null, within])

const isCompared = ({ view }) => view.tree === 'base' || view.tree === 'pinned'

/** A version to compare with comes after every index of what a workspace holds. */
const comparedLast = ([, a], [, b]) => Number(isCompared(a)) - Number(isCompared(b))

/** A worktree is known by its folder. A folder workspace has only the name of its project. */
export const worktreeName = (workspaceId) =>
  workspaceId.startsWith('folder:')
    ? null
    : workspaceId.slice(workspaceId.lastIndexOf('/') + 1).replace(/^worktree:/, '')

/** Which version of which workspace is explored. It builds an index only when the user asks. */
export function createIndexChoice({ select, button, freshness }, { t, ask, say, opened }) {
  let views = new Map()
  let current = null
  /** The compared version someone came for, which the host leaves out of its list. */
  let pinned = null
  /** The workspace someone came for: a paired device knows it by another ID than this panel gets. */
  let asked = null
  let project = ''
  let building = null
  let turns = 0

  function nameOf({ workspaceId, tree, baseCommit, within }) {
    const place = worktreeName(workspaceId) ?? project
    const version = {
      working: t('Working files'),
      head: t('Last commit'),
      base: t('Base {commit}', { commit: baseCommit?.slice(0, 7) ?? '' }),
      pinned: t('Compared version')
    }[tree]
    return [place, version, within].filter(Boolean).join(' · ')
  }

  function render() {
    select.replaceChildren(
      ...[...views].map(([key, { view, index }]) =>
        element(
          'option',
          { value: key },
          index ? nameOf(view) : t('{name} (not indexed)', { name: nameOf(view) })
        )
      )
    )
    select.value = current ?? ''
    const shown = views.get(current)
    // A base or compared index names a version that only its caller knows how to choose again.
    button.hidden = !shown || isCompared(shown)
    button.textContent = t(building ? 'Stop' : shown?.index ? 'Update index' : 'Build index')
  }

  function sayFresh(text) {
    freshness.hidden = !text
    freshness.textContent = text
  }

  async function reload(place) {
    const turn = ++turns
    const answer = await ask(
      'explorer.indexes',
      place?.workspaceId ? { workspaceId: place.workspaceId } : {}
    )
    if (turn !== turns) {
      return null
    }
    if (answer?.status !== 'ok') {
      return false
    }
    if (place?.workspaceId) {
      const { workspaceId = place.workspaceId } = answer
      const askedAs = place.askedAs ?? place.workspaceId
      asked = askedAs === workspaceId ? null : { workspaceId, askedAs }
    }
    views = new Map()
    for (const workspaceId of answer.workspaces) {
      const trees = workspaceId.startsWith('folder:') ? ['working'] : ['working', 'head']
      for (const tree of trees) {
        const view = { workspaceId, tree }
        views.set(keyOf(view), { view, index: null })
      }
    }
    for (const index of [...answer.indexes, ...(pinned ? [pinned] : [])]) {
      const { workspaceId, tree, baseCommit, within } = index
      const view = { workspaceId, tree, baseCommit, within }
      const key = keyOf(view)
      // Two bases can lead to one commit, and the newest index comes first.
      if (!views.get(key)?.index) {
        views.set(key, { view, index })
      }
    }
    render()
    return true
  }

  async function build() {
    const { view } = views.get(current)
    const operationId = crypto.randomUUID()
    const { workspaceId, tree, within } = view
    building = operationId
    render()
    say(t('Building the index…'))
    let result
    do {
      result = await ask('explorer.refresh', {
        operationId,
        workspaceId,
        tree,
        ...(within ? { within } : {})
      })
      if (building !== operationId) {
        return
      }
      if (result?.status === 'building') {
        const { done, total } = result
        say(t('Building the index: {done} of {total}', { done, total }))
      }
    } while (result?.status === 'building')
    building = null
    render()
    const listed = result?.status === 'ready' ? await reload() : false
    if (listed) {
      sayFresh('')
      opened()
    } else if (listed === false) {
      say(t(REFUSALS[result?.reason] ?? FAILED), true)
    }
  }

  function stop() {
    const target = building
    building = null
    void ask('explorer.cancel', { target })
    render()
    say(t('Stopped. The last index stays.'))
  }

  button.addEventListener('click', () => (building ? stop() : void build()))
  select.addEventListener('change', () => {
    if (building) {
      stop()
    }
    current = select.value
    sayFresh('')
    render()
    opened()
  })

  return {
    current() {
      const { view = null, index = null } = views.get(current) ?? {}
      const renamed = view && view.workspaceId === asked?.workspaceId
      return { view: renamed ? { ...view, askedAs: asked.askedAs } : view, index }
    },
    /** Drops what is still being listed. What is chosen stays. */
    supersede() {
      turns += 1
    },
    clear() {
      turns += 1
      building = null
      views = new Map()
      current = null
      pinned = null
      asked = null
      sayFresh('')
      render()
    },
    /**
     * Lists the indexes of a project and chooses one: the wanted one, or else the newest. False
     * when it could not, and null when another project took over.
     */
    async open(place, name) {
      building = null
      project = name
      current = null
      pinned = place?.tree === 'pinned' && place.generationId ? place : null
      asked = null
      sayFresh('')
      const listed = await reload(place)
      if (!listed) {
        return listed
      }
      const wanted = place && { ...place, workspaceId: asked?.workspaceId ?? place.workspaceId }
      const all = [...views].sort(comparedLast)
      const of = (workspaceId) =>
        all.find(([, one]) => one.index && one.view.workspaceId === workspaceId)
      const key = wanted ? keyOf(wanted) : null
      const newest = all
        .filter(([, one]) => one.index)
        .sort((a, b) => comparedLast(a, b) || b[1].index.publishedAt - a[1].index.publishedAt)[0]
      const [chosen = null] =
        (key !== null && views.get(key)?.index && [key]) ||
        (wanted && of(wanted.workspaceId)) ||
        (key !== null && views.has(key) && [key]) ||
        newest ||
        all[0] ||
        []
      current = chosen
      render()
      opened()
      return true
    },
    /**
     * Says when the workspace changed after it was read. The index still shows what it was. True only
     * when the working files are the ones that were read.
     */
    async check() {
      const turn = turns
      const shown = current
      const { index } = views.get(shown)
      // A pinned version never changes, so there is nothing to compare it with.
      if (index.tree === 'pinned') {
        return false
      }
      const answer = await ask('explorer.check', { generationId: index.generationId })
      if (turn !== turns || shown !== current) {
        return false
      }
      sayFresh(
        answer?.status === 'outdated'
          ? t('Files changed after this index was built. Update it to see them.')
          : answer?.status === 'current'
            ? ''
            : t("Couldn't compare this index with the workspace.")
      )
      return answer?.status === 'current' && index.tree === 'working'
    }
  }
}
