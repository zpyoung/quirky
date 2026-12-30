import markup from '../../../plugins/project-resources/src/ui/resources.html?raw'
import styles from '../../../plugins/project-resources/src/ui/resources.css?inline'
import script from '../../../plugins/project-resources/src/ui/resources.js?inline'
import { commandsInvokeParams } from '../../../src/shared/plugins/plugin-host-api'
import { PANEL_PUSH_TYPE } from '../../../src/shared/plugins/plugin-panel-session-wire'
import { createPluginPanelRender } from '../plugin-panel'
import {
  captureId,
  collectionId,
  createProjectResourcesData,
  exampleLink,
  exampleText,
  fileTarget,
  resourceId
} from './ProjectResources-data'

export const screens = [
  'Library',
  'Empty library',
  'Loading',
  'Unavailable',
  'No project access',
  'Collection',
  'Detail',
  'Save link',
  'Save text',
  'Save file',
  'Save retry',
  'Capture review',
  'Search',
  'Checks',
  'Project home',
  'Presets',
  'Preset preview',
  'Start work preview',
  'Start work history',
  'Paired library',
  'Paired history'
] as const
export type ResourceArgs = { screen: (typeof screens)[number]; slotId?: string }
export const panelTitle = 'Project Resources'

// These views aren't persisted by the panel. Open them with the same controls a user uses,
// after the real restore protocol has brought their containing view into place.
function openViewControl() {
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.data?.type !== 'storybook.resource-control') {
      return
    }
    const selector = event.data.selector
    if (
      ![
        '#check-all',
        '#presets [data-control^="preset-open:"]',
        '#start [data-control^="preview-"]'
      ].includes(selector)
    ) {
      return
    }
    const open = () => {
      const button = document.querySelector(selector)
      if (!(button instanceof HTMLButtonElement) || button.disabled || button.closest('[hidden]')) {
        return false
      }
      button.click()
      return true
    }
    if (!open()) {
      const observer = new MutationObserver(() => {
        if (open()) {
          observer.disconnect()
        }
      })
      observer.observe(document.body, { attributes: true, childList: true, subtree: true })
      window.addEventListener('pagehide', () => observer.disconnect(), { once: true })
    }
  })
}

export const renderProjectResources = createPluginPanelRender<ResourceArgs>({
  title: panelTitle,
  content: `<style>${styles}</style>${markup}<script>${script}\n;(${openViewControl.toString()})()</script>`,
  createSession(environment, { screen, slotId }) {
    const { key, invoke } = createProjectResourcesData(environment, screen)
    const restore = (value: Record<string, unknown>) => ({
      type: 'quirky.view.restore',
      version: 1,
      value: { key, ...value }
    })
    const starting = { goal: '', chosen: [] }
    const push = (event: Record<string, unknown>) => ({ type: PANEL_PUSH_TYPE, pushes: [event] })
    function open(panelWindow: Window, selector: string) {
      panelWindow.postMessage({ type: 'storybook.resource-control', selector }, '*')
    }
    return {
      async callPanelAction({ action, params }) {
        if (action !== 'commands.invoke') {
          return { ok: false, code: 'unavailable', error: 'This action requires the desktop host.' }
        }
        const parsed = commandsInvokeParams.safeParse(params)
        if (!parsed.success) {
          return { ok: false, code: 'unavailable', error: 'Invalid Project Resources command.' }
        }
        try {
          return { ok: true, value: { result: await invoke(parsed.data.id, parsed.data.args) } }
        } catch (error) {
          return {
            ok: false,
            code: 'unavailable',
            error: error instanceof Error ? error.message : 'Project Resources did not respond.'
          }
        }
      },
      onLoad(panelWindow) {
        const show = (value: Record<string, unknown>) =>
          panelWindow.postMessage(restore(value), '*')
        if (slotId) {
          panelWindow.postMessage(push({ kind: 'panel-slot', projectKey: key, slotId }), '*')
        }
        switch (screen) {
          case 'Collection':
            show({ collectionId })
            break
          case 'Detail':
            show({ only: resourceId })
            break
          case 'Save link':
          case 'Save retry':
            show({ kind: 'url', address: exampleLink, name: 'Incident log' })
            break
          case 'Save text':
            show({ kind: 'snippet', text: exampleText, name: 'Staging note' })
            break
          case 'Save file':
            show({
              kind: 'file',
              file: { chosen: { key, target: fileTarget }, mode: 'any' },
              name: 'Release rollback plan'
            })
            break
          case 'Capture review':
            panelWindow.postMessage(push({ kind: 'capture-review', captureId }), '*')
            break
          case 'Search':
            show({ query: 'Observatory' })
            break
          case 'Checks':
            open(panelWindow, '#check-all')
            break
          case 'Project home':
          case 'Presets':
            if (!slotId) {
              show({ home: true })
            }
            break
          case 'Preset preview':
            show({ home: true })
            open(panelWindow, '#presets [data-control^="preset-open:"]')
            break
          case 'Start work preview':
            show({ starting })
            open(panelWindow, '#start [data-control^="preview-"]')
            break
          case 'Start work history':
          case 'Paired history':
            show({ starting })
            break
        }
      }
    }
  }
})
