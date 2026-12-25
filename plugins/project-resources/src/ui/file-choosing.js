import { refusalMessage } from './refusal-messages.js'

const find = (selector) => document.querySelector(selector)

const UNPICKED = {
  busy: 'Finish in the file chooser that is already open.',
  unavailable: "That can't be saved. Choose a file or folder that this Mac can read.",
  unsupported: 'Choose files in the desktop app on the Mac that has this project.'
}

/** Shows the native file chooser. Resolves to null once it has said why nothing was chosen. */
export async function pickFile({ change, say }, item) {
  const operationId = crypto.randomUUID()
  let result
  do {
    result = await change('files.pick', { operationId, item })
  } while (result?.ok && result.value.status === 'choosing')
  if (result && !result.ok) {
    say(refusalMessage(result.code), true)
  } else if (result?.value.status === 'picked') {
    return result.value
  } else if (UNPICKED[result?.value.status]) {
    say(UNPICKED[result.value.status], true)
  }
  return null
}

export function inAnyCheckout(target) {
  if (target.kind !== 'workspace-path') {
    return target
  }
  const { workspaceKey: _checkout, ...path } = target
  return { ...path, kind: 'project-path' }
}

/** The part of the save form that holds a file, some of its lines or a folder. */
export function createFileChoosing(panel) {
  const { t, state, say, change } = panel
  const summary = find('#chosen')
  const hint = find('#chosen-hint')
  const mode = find('#mode')
  const onlyLines = find('#only-lines')
  /** `{key, target, checkout}`. It only counts for the project it was chosen in. */
  let chosen = null

  const current = () => (chosen?.key === state.key ? chosen : null)
  const hasCheckouts = ({ key, target }) =>
    target.kind === 'workspace-path' && key.startsWith('project:')

  const nameOf = ({ target, checkout }) =>
    target.name ?? (target.path === '.' && checkout ? checkout : target.path)

  function hintFor({ target }) {
    if (target.kind === 'external-item') {
      return t('This is outside the project. Opening it shows it in Finder.')
    }
    return target.item === 'folder' ? t('Only the folder is saved, not what is in it.') : ''
  }

  function render() {
    const choice = current()
    const lines = choice?.target.lines
    summary.textContent = choice ? nameOf(choice) : t('No file or folder chosen')
    hint.textContent = choice ? hintFor(choice) : ''
    find('#mode-field').hidden = !choice || !hasCheckouts(choice)
    find('#mode-exact').textContent = t('Only in this checkout: {name}', {
      name: choice?.checkout ?? ''
    })
    find('#lines-field').hidden = !lines
    find('#lines-field span').textContent = lines
      ? t('Only lines {start} to {end}', { start: lines.start, end: lines.end })
      : ''
  }

  function take({ target, checkout }) {
    chosen = { key: state.key, target, checkout }
    onlyLines.checked = true
    render()
  }

  async function pick(item) {
    if (panel.isBusy()) {
      return
    }
    say('')
    const picked = await pickFile(panel, item)
    if (picked) {
      take(picked)
      panel.focusSave('name')
    }
  }
  find('#choose-file').addEventListener('click', () => void pick('file'))
  find('#choose-folder').addEventListener('click', () => void pick('folder'))

  return {
    render,
    /** Takes the file open in the editor. Unsaved lines can't be matched to the file on disk. */
    async fromEditor({ path, workspaceId, lines, unsaved }) {
      const result = await change('files.describe', {
        workspaceKey: workspaceId,
        path,
        ...(lines && !unsaved ? { lines } : {})
      })
      if (!result) {
        return
      }
      if (!result.ok) {
        say(refusalMessage(result.code), true)
        return
      }
      take(result.value)
      panel.focusSave('name')
      if (lines && unsaved) {
        say(
          'This file has unsaved changes, so the whole file is chosen. To keep only your lines, save the file and run the command again.',
          true
        )
      }
    },
    target() {
      const choice = current()
      if (!choice) {
        return null
      }
      const { lines, ...whole } = choice.target
      const target = lines && onlyLines.checked ? choice.target : whole
      return hasCheckouts(choice) && mode.value === 'exact' ? target : inAnyCheckout(target)
    },
    clear() {
      chosen = null
      render()
    },
    capture: () => ({ chosen, mode: mode.value, onlyLines: onlyLines.checked }),
    restore(value) {
      if (!chosen && value?.chosen?.target) {
        chosen = value.chosen
        mode.value = value.mode === 'exact' ? 'exact' : 'any'
        onlyLines.checked = value.onlyLines !== false
      }
      render()
    }
  }
}
