import { fillText } from './test-commands-view.js'

export function keptSize(bytes) {
  return bytes < 1024 * 1024
    ? `${Math.ceil(bytes / 1024)} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function deleteControls({ el, t, busy, confirming, onConfirming, onChange }) {
  if (!confirming) {
    return el('button', {
      type: 'button',
      text: t.replayDelete,
      disabled: busy || undefined,
      onClick: () => onConfirming(true)
    })
  }
  return el('div', { className: 'row-actions', role: 'group', 'aria-label': t.replayDelete }, [
    el('span', { text: t.replayDeleteConfirm }),
    el('button', {
      type: 'button',
      className: 'destructive-action',
      text: t.replayDeleteNow,
      disabled: busy || undefined,
      onClick: () => void onChange({ change: 'delete' })
    }),
    el('button', {
      type: 'button',
      text: t.replayDeleteCancel,
      disabled: busy || undefined,
      onClick: () => onConfirming(false)
    })
  ])
}

/** The project's choice to keep what runs were given and what they produced. */
export function renderReplayContent(view) {
  const { el, t, settings, draft, busy, failed, onDraft, onChange } = view
  if (!settings) {
    return null
  }
  const shown = draft ?? settings
  const keep = el('input', {
    type: 'checkbox',
    checked: shown.keepContent ? '' : undefined,
    disabled: busy || undefined
  })
  const days = el('input', {
    type: 'number',
    min: 1,
    max: 365,
    step: 1,
    required: '',
    disabled: busy || undefined
  })
  days.value = String(shown.retentionDays)
  // The panel rebuilds itself on every change, so a choice not yet saved has to outlive these inputs.
  const keepDraft = () => onDraft({ keepContent: keep.checked, retentionDays: days.value })
  keep.addEventListener('change', keepDraft)
  days.addEventListener('input', keepDraft)
  return el('section', { className: 'card launch-form', 'aria-label': t.replayTitle }, [
    el('strong', { text: t.replayTitle }),
    el('label', { className: 'checkbox-label' }, [keep, t.replayKeep]),
    el('p', { className: 'status-line', text: t.replayExplained }),
    el('label', {}, [t.replayDays, days]),
    el('div', { className: 'row-actions' }, [
      el('button', {
        type: 'button',
        text: t.replaySave,
        disabled: busy || undefined,
        onClick: () => {
          if (days.reportValidity()) {
            void onChange({
              change: 'settings',
              keepContent: keep.checked,
              retentionDays: Number(days.value)
            })
          }
        }
      })
    ]),
    el('p', {
      text:
        settings.kept.count === 0
          ? t.replayKeptNone
          : fillText(t.replayKept, { size: keptSize(settings.kept.bytes) })
    }),
    settings.kept.count === 0 ? null : deleteControls(view),
    failed ? el('p', { role: 'alert', text: t.replayFailed }) : null
  ])
}
