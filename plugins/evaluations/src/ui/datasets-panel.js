import { invoke } from '@quirky/plugin-sdk/panel'
import { datasetCaseResults } from './dataset-case-view.js'
import { datasetCounts, datasetsResults, runOutputResults } from './datasets-view.js'

// A panel message holds 64 KiB, and a character can take several bytes.
const UPLOAD_PART = 12_000
const VERIFY_AGAIN_MS = 1000

/** The Datasets half of the panel. It redraws only after an action, so typed text is kept. */
export function datasetsPanel({ t, has, values, state, say, draw, explain, openRun }) {
  const view = { caseKey: null, runId: null, offset: 0, texts: new Map() }
  let version = 0

  const call = (command, input) => invoke(command, { projectKey: state.projectKey, ...input })

  function complain({ problem, detail }) {
    const [kind, reason] = problem.split('.')
    const key = `problem.${kind}`
    const text = has(key) ? t(key, { reason }) : t('problem.other', { reason: problem })
    say(detail ? `${text} ${detail}` : text, true)
  }

  const noteField = () => document.getElementById('review-note')
  function clearNote() {
    const field = noteField()
    if (field) {
      field.value = ''
    }
  }

  function navigate(changes, focus) {
    if ('caseKey' in changes || 'runId' in changes) {
      view.texts.clear()
    }
    Object.assign(view, changes)
    show(focus).catch(explain)
  }

  async function act(input, focus) {
    say(t('working'))
    const result = await call('datasets.act', input)
    if (result.problem) {
      complain(result)
      return null
    }
    clearNote()
    if (input.action === 'redact' || input.action === 'withdraw') {
      view.texts.clear()
    }
    await show(focus)
    say(t('done'))
    return result
  }
  const start = (input, focus) => void act(input, focus).catch(explain)

  async function upload(file) {
    const uploadId = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const text = await file.text()
    for (let index = 0; index * UPLOAD_PART < Math.max(1, text.length); index += 1) {
      const part = text.slice(index * UPLOAD_PART, (index + 1) * UPLOAD_PART) || ' '
      const result = await call('datasets.upload', { uploadId, index, text: part })
      if (result.problem) {
        complain(result)
        return null
      }
    }
    return uploadId
  }

  async function addFromFile(file, input) {
    say(t('working'))
    const uploadId = await upload(file)
    const added = uploadId && (await call('datasets.act', { ...input, uploadId }))
    if (!added) {
      return
    }
    if (added.problem) {
      complain(added)
      return
    }
    clearNote()
    view.texts.clear()
    Object.assign(view, { caseKey: added.caseKey, runId: null })
    await show('heading')
    say(t(added.added ? 'caseAdded' : 'caseKnown'))
  }

  async function verify(data) {
    const { projectKey } = state
    const request = { action: 'verify', caseKey: data.caseKey, revision: data.revision }
    say(t('checking'))
    let result = await call('datasets.act', request)
    let running = result.running
    while (running && projectKey === state.projectKey && view.caseKey === data.caseKey) {
      await new Promise((resolve) => setTimeout(resolve, VERIFY_AGAIN_MS))
      // Asking to verify again would start over when the checks have just ended.
      result = await call('datasets.read', { view: 'case', caseKey: data.caseKey })
      running = result.verifying
    }
    if (result.problem) {
      complain(result)
    } else if (!running) {
      await show('verify')
      say(t('done'))
    }
  }

  async function showText(data, document, step) {
    const { texts } = view
    if (step === 'close') {
      texts.delete(document)
    } else {
      const { text = '', nextOffset = 0 } = texts.get(document) ?? {}
      const page = await call('datasets.read', {
        view: 'text',
        caseKey: data.caseKey,
        revision: data.revision,
        document,
        offset: nextOffset
      })
      if (page.problem) {
        complain(page)
        return
      }
      texts.set(document, { text: text + page.text, nextOffset: page.nextOffset })
    }
    drawCase(data, `document:${document}`)
  }

  function drawCase(data, focus) {
    draw(
      datasetCaseResults(data, {
        t,
        values,
        say,
        texts: view.texts,
        note: noteField()?.value,
        act: (input) => start(input, 'heading'),
        importCase: (file, caseKey) =>
          void addFromFile(file, { action: 'import', caseKey }).catch(explain),
        verify: () => void verify(data).catch(explain),
        showText: (document, step) => void showText(data, document, step).catch(explain),
        back: () => navigate({ caseKey: null }, `case:${data.caseKey}`)
      }),
      focus
    )
  }

  function drawList(data, focus) {
    draw(
      datasetsResults(data, {
        t,
        values,
        act: (input) => start(input),
        importCase: (file) => void addFromFile(file, { action: 'import' }).catch(explain),
        openCase: (caseKey) => navigate({ caseKey }, 'heading'),
        turnPage: (step) => navigate({ offset: Math.max(0, view.offset + step * data.pageSize) })
      }),
      focus
    )
  }

  /** Draws what the Datasets section is at. Anything asked for later wins. */
  async function show(focus) {
    const current = (version += 1)
    const { caseKey, runId, offset } = view
    const data = await call(
      'datasets.read',
      caseKey
        ? { view: 'case', caseKey }
        : runId
          ? { view: 'run-outputs', runId }
          : { view: 'list', offset }
    )
    if (current !== version || state.section !== 'datasets') {
      return
    }
    say('')
    if (data.problem) {
      complain(data)
      draw([], focus)
    } else if (caseKey) {
      drawCase(data, focus)
    } else if (runId) {
      draw(
        runOutputResults(data, {
          t,
          values,
          back: () => openRun(runId),
          curate: (outputKey, file) =>
            void addFromFile(file, { action: 'curate', runId, outputKey }).catch(explain)
        }),
        focus
      )
    } else if (data.cases) {
      drawList(data, focus)
    } else {
      draw(datasetCounts(data, { t }), focus)
    }
  }

  return {
    show,
    reset: (runId = null) => {
      view.texts.clear()
      Object.assign(view, { caseKey: null, runId, offset: 0 })
    }
  }
}
