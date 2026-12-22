import { button, element, group, note } from '../controls.js'
import { t } from './editor-text'

/** A second press stands in for the confirm dialog the sandboxed panel cannot open. */
export function confirmed(label: string, explanation: string, action: () => void): HTMLElement {
  const host = element('div', { class: 'wf-group' })
  const reset = (): void => {
    const ask = button(label, () => {
      const yes = button(t('Confirm'), action, 'primary')
      host.replaceChildren(note(explanation), group('actions', yes, button(t('Keep'), reset)))
      yes.focus()
    })
    host.replaceChildren(ask)
  }
  reset()
  return host
}
