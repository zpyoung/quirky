import { copyText } from '@quirky/plugin-sdk/copy-text'
import {
  amountOf,
  DOLLAR_MICROS,
  emptyStatement,
  folderList,
  foldersPage,
  statementOf
} from './attempt-folders-view.js'

/**
 * The page of open folders, whoever's attempts they are. `owner()` names those for the worker, such
 * as `{ experimentId }`. `goTo(isInFolders, focus)` shows this page or leaves it.
 */
export function attemptFolderWork({ commands, owner, goTo, ...parts }) {
  const { t, say, explain, call, complain, readText } = parts
  /** @type {Map<string, ReturnType<typeof emptyStatement>>} */
  const drafts = new Map()
  /** @type {Map<string, string>} */
  const tasks = new Map()
  /** @type {Map<string, string>} */
  const setups = new Map()

  /** Whether the person still looks at these folders when the worker has answered. */
  function watchOwner() {
    const before = JSON.stringify(owner())
    return () => JSON.stringify(owner()) === before
  }

  async function loadTask(workspaceId) {
    const text = await readText(commands.read, { view: 'task', workspaceId })
    if (text !== null) {
      tasks.set(workspaceId, text)
    }
    return text !== null
  }

  async function loadSetup(attemptId) {
    const text = await readText(commands.read, { view: 'setup', ...owner(), attemptId })
    if (text !== null) {
      setups.set(attemptId, text)
    }
    return text !== null
  }

  async function open() {
    const isHere = watchOwner()
    say(t('working'))
    const result = await call(commands.act, { action: 'open-folders', ...owner() })
    if (!isHere()) {
      return
    }
    // Some may be open even after a refusal.
    await goTo(true, 'heading')
    if (result.problem) {
      complain(result)
    } else {
      say(t('done'))
    }
  }

  async function copyList(data) {
    for (const { workspaceId, path, isWholeTask } of data.folders) {
      const isMissing = path !== null && !isWholeTask && !tasks.has(workspaceId)
      if (isMissing && !(await loadTask(workspaceId))) {
        return
      }
    }
    for (const { id, isWholeSetup } of data.arms) {
      const isUsed = data.folders.some(({ arm }) => arm === id)
      if (isUsed && isWholeSetup === false && !setups.has(id) && !(await loadSetup(id))) {
        return
      }
    }
    const arms = data.arms.map((arm) => ({ ...arm, setup: setups.get(arm.id) ?? arm.setup }))
    const text = folderList({ ...data, arms }, { t, wholeTask: (id) => tasks.get(id) })
    const isCopied = copyText(text)
    say(t(isCopied ? 'experiments.copied' : 'experiments.notCopied'), !isCopied)
  }

  async function take(data) {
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
    const isHere = watchOwner()
    say(t('working'))
    const result = await call(commands.act, { action: 'take-results', ...owner(), results })
    if (!isHere()) {
      return
    }
    if (result.problem) {
      complain(result)
      return
    }
    if (result.refused.length === 0) {
      await goTo(done.length < data.folders.length, 'heading')
      say(t('experiments.taken', { count: result.taken }))
      return
    }
    await goTo(true, 'heading')
    // One line can explain only one of them. The others are still in the list.
    complain(result.refused[0])
  }

  async function close({ workspaceId, number, cost }) {
    const spentMicros = amountOf(cost, DOLLAR_MICROS)
    if (spentMicros === undefined) {
      say(t('experiments.amountWrong', { number }), true)
      return
    }
    const isHere = watchOwner()
    say(t('working'))
    const result = await call(commands.act, { action: 'close-folder', workspaceId, spentMicros })
    if (!isHere()) {
      return
    }
    if (result.problem) {
      complain(result)
      return
    }
    await goTo(true, 'heading')
    say(t('done'))
  }

  function draftOf(workspaceId) {
    const draft = drafts.get(workspaceId) ?? emptyStatement()
    drafts.set(workspaceId, draft)
    return draft
  }

  return {
    open: () => void open().catch(explain),
    /** `back` leaves the page, and `backText` is what its button says. */
    page: (data, { back, backText }) =>
      foldersPage(data, {
        ...parts,
        back,
        backText,
        draftOf,
        wholeTask: (workspaceId) => tasks.get(workspaceId),
        showTask: (workspaceId) =>
          void loadTask(workspaceId)
            .then((isLoaded) => (isLoaded ? goTo(true, `close:${workspaceId}`) : undefined))
            .catch(explain),
        openFolders: () => void open().catch(explain),
        copyList: () => void copyList(data).catch(explain),
        take: () => void take(data).catch(explain),
        closeFolder: (folder) => void close(folder).catch(explain)
      })
  }
}
