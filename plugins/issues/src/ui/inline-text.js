import { conflictPicker } from './conflict-picker.js'
import { button, element, group, t } from './controls.js'

/**
 * Text edited in place. Blur or Cmd/Ctrl+Enter saves and Escape discards. The unsent text lives in
 * `draft`, so a redraw, reload or failed save never loses it.
 */
export function inlineText({ label, multiline, placeholder, maxlength, read, commit, draft }) {
  const node = element('div', { class: multiline ? 'editable multiline' : 'editable' })
  const hint = t('Click or press Enter to edit {field}', { field: label })
  let input
  let shown
  let saving = false
  let disposed = false

  function idle(focus) {
    input = undefined
    shown = read()
    const display = element(
      'div',
      {
        class: `display${shown ? '' : ' muted'}`,
        role: 'button',
        tabindex: '0',
        title: hint,
        click: () => {
          // A drag to select the text must not turn into an edit.
          if (!String(window.getSelection())) {
            edit()
          }
        },
        keydown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            edit()
          }
        }
      },
      shown || placeholder
    )
    node.replaceChildren(display)
    if (focus) {
      display.focus()
    }
  }

  function edit(focus = true) {
    const stored = draft.get()
    const base = stored?.base ?? read()
    const text = stored?.text ?? base
    input = element(multiline ? 'textarea' : 'input', {
      'aria-label': label,
      maxlength,
      rows: multiline ? 6 : undefined,
      input: () => draft.set({ text: input.value, base: draft.get()?.base ?? base }),
      keydown: (event) => {
        if (event.isComposing) {
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          draft.clear()
          idle(true)
        } else if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          void save(true)
        }
      },
      blur: (event) => {
        // Removing a focused field also blurs it; only a user leaving it saves.
        if (!disposed && event.target === input && !node.contains(event.relatedTarget)) {
          void save(false)
        }
      }
    })
    input.value = text
    node.replaceChildren(input)
    if (focus) {
      input.focus()
    } else if (stored && stored.base !== read()) {
      conflict(stored.text)
    }
  }

  function conflict(yours) {
    node.querySelector('.conflict, .save-error')?.remove()
    node.append(
      conflictPicker({
        label,
        yours,
        theirs: read(),
        keep: () => {
          draft.set({ text: input.value, base: read() })
          void save(true)
        },
        take: () => {
          draft.clear()
          idle(true)
        }
      })
    )
  }

  async function save(focus) {
    if (saving || !input) {
      return
    }
    const stored = draft.get()
    if (!stored || stored.text === read()) {
      draft.clear()
      idle(focus)
      return
    }
    saving = true
    node.setAttribute('aria-busy', 'true')
    const outcome = await commit(stored.text, stored.base)
    saving = false
    node.removeAttribute('aria-busy')
    if (disposed || !input) {
      if (outcome.kind === 'saved') {
        draft.clear()
      }
      return
    }
    if (outcome.kind === 'saved') {
      if (input.value === stored.text) {
        draft.clear()
        idle(focus)
      } else {
        draft.set({ text: input.value, base: read() })
      }
      return
    }
    if (outcome.kind === 'conflict') {
      conflict(input.value)
      return
    }
    node.querySelector('.conflict, .save-error')?.remove()
    node.append(
      element(
        'div',
        { class: 'save-error', role: 'alert' },
        group(
          'actions',
          outcome.message,
          button(t('Retry'), () => void save(true))
        )
      )
    )
  }

  if (draft.get()) {
    edit(false)
  } else {
    idle(false)
  }
  return {
    node,
    sync() {
      if (!input && shown !== read() && !node.contains(document.activeElement)) {
        idle(false)
      }
    },
    dispose() {
      disposed = true
    }
  }
}
