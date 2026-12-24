import { duplicatePreview } from './duplicate-preview.js'
import {
  button,
  element,
  field,
  form,
  group,
  heading,
  issueRow,
  kinds,
  note,
  primary,
  priorities,
  split,
  t
} from './controls.js'

const draftKey = (projectKey) => JSON.stringify([projectKey, 'Quick', ''])
const fields = ['title', 'description', 'kind', 'priority', 'labels', 'location']

/** The compact create form shown in the host's dialog. */
export function quickCreate({ selection, projects, drafts, call, close, openIssue, choose }) {
  const preset = projects.some((project) => project.key === selection.projectKey)
    ? selection.projectKey
    : undefined
  let projectKey =
    preset ??
    [...projects.map((project) => project.key), ''].find((key) => drafts[draftKey(key)]) ??
    (projects.length === 1 ? projects[0].key : '')
  const draft = { kind: 'task', priority: 'none', ...drafts[draftKey(projectKey)] }
  if (selection.editor && !draft.title && !draft.location) {
    draft.location = [selection.editor.path, selection.editor.line].filter(Boolean).join(':')
  }
  const preview = duplicatePreview({
    call,
    candidate: () => ({ projectKey, title: draft.title, location: draft.location }),
    open: openIssue
  })
  const warnings = preview.node
  const status = element('p', { role: 'status' })
  let busy = false

  function keep() {
    drafts[draftKey(projectKey)] = { ...draft }
  }

  function clearText() {
    preview.clear()
    for (const key of ['title', 'description', 'labels', 'location']) {
      delete draft[key]
      editor.querySelector(`[name="${key}"]`).value = ''
    }
  }

  async function submit(then, confirmed = false) {
    if (busy) {
      return
    }
    const name = draft.title?.trim()
    if (!projectKey || !name) {
      status.textContent = projectKey ? t('Enter an issue title.') : t('Select a project or folder')
      return
    }
    busy = true
    status.textContent = t('Waiting for the project host…')
    try {
      const result = await call(
        'create',
        {
          title: name,
          description: draft.description ?? '',
          kind: draft.kind,
          priority: draft.priority,
          labels: split(draft.labels ?? ''),
          ...(draft.location ? { location: draft.location } : {}),
          notDuplicate: confirmed
        },
        projectKey
      )
      if (result.kind === 'duplicates') {
        status.textContent = ''
        warnings.replaceChildren(
          heading(t('Possible duplicates')),
          group(
            'list',
            result.matches.map((match) =>
              issueRow(
                match.issue,
                (id) => openIssue(projectKey, id),
                match.possibleRegression ? t('Possible regression') : ''
              )
            )
          ),
          button(t('File as a distinct issue'), () => void submit(then, true))
        )
        return
      }
      delete drafts[draftKey(projectKey)]
      if (then === 'close') {
        clearText()
        close()
      } else if (then === 'open') {
        openIssue(projectKey, result.issue.id)
      } else {
        clearText()
        warnings.replaceChildren()
        status.textContent = t('Filed {id}.', { id: result.issue.id })
        editor.querySelector('[name="title"]').focus()
      }
    } catch (error) {
      status.textContent = error.message
    } finally {
      busy = false
    }
  }

  const editor = form(
    () => void submit('close'),
    !preset &&
      field('project', t('File in'), projectKey, {
        choices: [
          ['', t('Select a project or folder')],
          ...projects.map((project) => [project.key, project.name])
        ]
      }),
    field('title', t('Title'), draft.title, {
      required: true,
      maxlength: 300,
      'data-autofocus': true
    }),
    warnings,
    field('description', t('Description'), draft.description, { lines: 4 }),
    group(
      'fields even',
      field('kind', t('Kind'), draft.kind, { choices: kinds }),
      field('priority', t('Priority'), draft.priority, { choices: priorities })
    ),
    group(
      'fields even',
      field('labels', t('Labels'), draft.labels, { placeholder: t('Separate with commas') }),
      field('location', t('Location'), draft.location, { placeholder: t('path or path:line') })
    ),
    note(t('Starts in Backlog')),
    group(
      'stack quick-footer',
      status,
      group(
        'actions',
        primary(t('Create')),
        button(t('Create and open'), () => void submit('open')),
        button(t('Create more'), () => void submit('more')),
        button(t('Cancel'), close)
      )
    )
  )
  // The host dialog already shows the title, so it only names the form.
  editor.setAttribute('aria-label', t('New issue'))
  editor.addEventListener('input', (event) => {
    const { name, value } = event.target
    if (fields.includes(name)) {
      draft[name] = value
      if (name === 'title' || name === 'location') {
        preview.refresh()
      }
      keep()
    }
  })
  editor.querySelector('[name="project"]')?.addEventListener('change', (event) => {
    delete drafts[draftKey(projectKey)]
    projectKey = event.target.value
    choose(projectKey)
    keep()
    preview.refresh()
  })
  editor.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) {
      event.preventDefault()
      void submit('close')
    }
  })
  if (draft.title || draft.description) {
    keep()
  }
  preview.refresh()
  return [editor]
}
