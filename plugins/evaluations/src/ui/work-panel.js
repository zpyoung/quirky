import { panelRequests } from './panel-requests.js'
import { workResults, workTaskResults } from './work-view.js'

/** What became of the work in chats. It redraws only after an action. */
export function workPanel({ t, has, values, state, say, draw, explain }) {
  /** @type {{ taskId: string | null, state: string, offset: number, isForgetting: boolean }} */
  const start = { taskId: null, state: '', offset: 0, isForgetting: false }
  const view = { ...start }
  let version = 0
  const { call, complain, upload } = panelRequests({ t, has, state, say })

  function navigate(changes, focus) {
    Object.assign(view, changes)
    show(focus).catch(explain)
  }

  async function act(input, focus = 'heading') {
    const current = version
    say(t('working'))
    const result = await call('workEvidence.act', input)
    if (current !== version) {
      return
    }
    if (result.problem) {
      complain(result)
      return
    }
    view.isForgetting = false
    await show(focus)
    if (result.imported) {
      say(t('work.imported', result.imported))
    } else {
      say(t(`work.outcome.${result.outcome}`), result.outcome === 'failed')
    }
  }

  async function importFile(file) {
    say(t('working'))
    const uploadId = await upload(file)
    if (uploadId) {
      await act({ action: 'import', uploadId }, 'import')
    }
  }

  async function show(focus) {
    const current = (version += 1)
    const { taskId } = view
    const data = await call(
      'workEvidence.read',
      taskId
        ? { view: 'task', taskId }
        : { view: 'report', state: view.state || null, offset: view.offset }
    )
    if (current !== version || state.section !== 'work') {
      return
    }
    if (data.problem) {
      complain(data)
      if (taskId) {
        view.taskId = null
      }
      return
    }
    say('')
    const context = { t, has, values }
    draw(
      taskId
        ? workTaskResults(data.task, {
            ...context,
            back: () => navigate({ taskId: null }, `work:${taskId}`)
          })
        : workResults(data, {
            ...context,
            view,
            filter: (changes) => navigate({ offset: 0, ...changes }, 'state'),
            turnPage: (step) =>
              navigate({ offset: Math.max(0, view.offset + step * data.pageSize) }, 'heading'),
            open: (id) => navigate({ taskId: id }, 'heading'),
            askToForget: (isForgetting) => navigate({ isForgetting }, 'forget'),
            act: (input, focus) => void act(input, focus).catch(explain),
            importFile: (file) => void importFile(file).catch(explain)
          }),
      focus
    )
  }

  return {
    show,
    reset() {
      version += 1
      Object.assign(view, start)
    }
  }
}
