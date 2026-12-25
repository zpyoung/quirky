import { closePanel, invoke, onCaptureReview } from '@quirky/plugin-sdk/panel'
import { scopeOptions } from '../scope-options'
import { copyHint, pickedKind } from './capture-description.js'
import { button, element } from './panel-element.js'
import { refusalMessage } from './refusal-messages.js'
import { nameOf } from './resource-name.js'
import { NEEDS_PURPOSE } from './row-editing.js'

/**
 * The review of one thing the user picked elsewhere in the app. Nothing is saved, and no text is
 * kept, until they say so here. It takes the place of the list while it is open.
 */
export function createCaptureReview({ t, language, unreachable }, main) {
  const root = main.querySelector('#review')
  const option = (value, text) => element('option', { value }, text)
  let turn = 0

  function field(label, input, hint = null) {
    return element(
      'label',
      { class: 'field' },
      element('span', {}, t(label)),
      input,
      hint && element('span', { class: 'hint' }, t(hint))
    )
  }

  function showOnly(message) {
    const close = button(t('Close'), 'close', closePanel, { class: 'primary' })
    root.replaceChildren(
      element('p', { role: 'status' }, message),
      element('div', { class: 'actions' }, close)
    )
    close.focus()
  }

  async function begin(captureId) {
    const at = ++turn
    main.classList.add('reviewing')
    root.hidden = false
    root.replaceChildren(element('p', { role: 'status' }, t('Loading…')))
    try {
      const { projects } = await invoke('panel.projects', {})
      const answer =
        projects.length > 0
          ? await invoke('captures.review', { projectKey: projects[0].key, captureId })
          : null
      if (at !== turn) {
        return
      }
      if (!answer) {
        showOnly(
          t('No projects are shared with this plugin. Choose them in Settings, under Plugins.')
        )
      } else if (!answer.ok) {
        showOnly(t(refusalMessage(answer.code)))
      } else {
        review(answer.value.draft, projects)
      }
    } catch {
      if (at === turn) {
        showOnly(t(unreachable))
      }
    }
  }

  function review(draft, projects) {
    const allowed = projects.filter(({ key }) => !draft.projectKey || key === draft.projectKey)
    if (allowed.length === 0) {
      showOnly(t('This project is no longer shared with this plugin.'))
      return
    }
    const at = turn
    const { source, excerpt } = draft
    let collections = []
    let submission = null
    let saving = false

    const project = element(
      'select',
      { name: 'project', change: () => void loadCollections() },
      ...scopeOptions(allowed, t).map(({ key, text }) => option(key, text))
    )
    project.value = allowed.some(({ key }) => key === draft.suggestedProjectKey)
      ? draft.suggestedProjectKey
      : allowed[0].key
    const collection = element('select', { name: 'collection' }, option('', t('No collection')))
    const title = element('input', {
      name: 'title',
      type: 'text',
      maxlength: '200',
      autocomplete: 'off'
    })
    title.value = draft.title
    const purpose = element('input', {
      name: 'purpose',
      type: 'text',
      maxlength: '300',
      autocomplete: 'off'
    })
    const visibility = element(
      'select',
      { name: 'visibility' },
      option('people', t('Only people')),
      option('agents', t('People and agents'))
    )
    const keep = element('input', { name: 'keep', type: 'checkbox' })
    const feedback = element('p', { role: 'status', 'aria-live': 'polite' })
    const save = button(t('Save'), 'save', () => void submit(), { class: 'primary' })
    const cancel = button(t('Cancel'), 'cancel', closePanel)

    function say(text, problem = false) {
      feedback.setAttribute('role', problem ? 'alert' : 'status')
      feedback.textContent = text ? t(text) : ''
    }

    /** Keeps the chosen collection when it is still there. */
    async function loadCollections() {
      const key = project.value
      const chosen = collection.value
      collections = []
      collection.replaceChildren(option('', t('No collection')))
      const listed = await invoke('collections.list', { projectKey: key }).catch(() => null)
      if (at !== turn || key !== project.value) {
        return
      }
      if (!listed?.ok) {
        say(listed ? refusalMessage(listed.code) : unreachable, true)
        return
      }
      collections = listed.value.items
      collection.append(...collections.map(({ id, name }) => option(id, name)))
      collection.value = collections.some(({ id }) => id === chosen) ? chosen : ''
    }

    function missing() {
      if (source.kind === 'terminal' && !keep.checked) {
        return [keep, 'Tick the box to save a copy of this text.']
      }
      if (!title.value.trim()) {
        return [title, 'Enter a name.']
      }
      return collection.value && !purpose.value.trim() ? [purpose, NEEDS_PURPOSE] : null
    }

    async function submit() {
      if (saving) {
        return
      }
      const problem = missing()
      if (problem) {
        say(problem[1], true)
        problem[0].focus()
        return
      }
      const chosen = collections.find(({ id }) => id === collection.value)
      const input = {
        projectKey: project.value,
        captureId: draft.captureId,
        title: title.value.trim(),
        purpose: purpose.value.trim() || null,
        visibility: visibility.value,
        keepText: keep.checked,
        addTo: chosen ? { collectionId: chosen.id, expectedRevision: chosen.revision } : null
      }
      const request = JSON.stringify(input)
      // A retry of the same save keeps its operation ID, so a lost reply can't save twice.
      if (submission?.request !== request) {
        submission = { request, operationId: crypto.randomUUID() }
      }
      saving = true
      save.disabled = true
      say('')
      const result = await invoke('captures.save', {
        ...input,
        operationId: submission.operationId
      }).catch(() => null)
      saving = false
      save.disabled = false
      if (at !== turn) {
        return
      }
      if (!result) {
        say(unreachable, true)
      } else if (result.ok) {
        sayResult(result.value, chosen)
      } else if (chosen && ['revision_conflict', 'not_found'].includes(result.code)) {
        await loadCollections()
        say('This collection changed somewhere else. Your text is kept. Try again.', true)
      } else {
        submission = null
        say(refusalMessage(result.code), true)
      }
    }

    function sayResult({ status, entry }, chosen) {
      const name = nameOf(entry)
      if (status === 'saved') {
        showOnly(chosen ? t('Added to “{collection}”.', { collection: chosen.name }) : t('Saved.'))
      } else if (chosen) {
        showOnly(
          t('Added to “{collection}”. It was already saved as “{name}”.', {
            collection: chosen.name,
            name
          })
        )
      } else {
        showOnly(t('Already saved as “{name}”. Nothing was changed.', { name }))
      }
    }

    const expires = source.kind === 'artifact' && source.expiresAt
    const about = element(
      'div',
      { class: 'about' },
      element('strong', {}, t(pickedKind(source))),
      source.kind === 'page' ? element('p', { class: 'meta' }, source.url) : null,
      expires
        ? element(
            'p',
            { class: 'meta' },
            t('It expires on {date}. The link stops working then.', {
              date: new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(expires)
            })
          )
        : null
    )
    const text =
      excerpt &&
      element(
        'div',
        { class: 'field' },
        element('pre', { class: 'snippet', tabindex: '0' }, excerpt.text),
        excerpt.shortened
          ? element('p', { class: 'hint' }, t('Only the start of what you selected fits.'))
          : null,
        element(
          'label',
          { class: 'choice' },
          keep,
          element('span', {}, t('Keep a copy of this text'))
        ),
        element('p', { class: 'hint' }, t(copyHint(draft)))
      )
    const form = element(
      'div',
      {
        class: 'form',
        keydown: (event) => {
          if (event.key === 'Enter' && !event.isComposing && event.target.type === 'text') {
            event.preventDefault()
            void submit()
          }
        }
      },
      about,
      text,
      field('Save to', project),
      field('Collection', collection),
      field('Name', title),
      field('Why it is worth keeping', purpose),
      field(
        'Who can use it',
        visibility,
        "Agents can't read saved resources yet. This choice applies once they can."
      ),
      feedback,
      element('div', { class: 'actions' }, save, cancel)
    )
    project.disabled = allowed.length === 1
    root.replaceChildren(form)
    title.focus()
    title.select()
    void loadCollections()
  }

  onCaptureReview((captureId) => void begin(captureId))
}
