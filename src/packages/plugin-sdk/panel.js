export { panelMessages } from './panel-translations.js'

export function onWorkflowPanel(handler) {
  const stop = window.quirky.on('panel-slot', ({ value }) => {
    if (!value?.token) {
      return
    }
    const { token, ...state } = value
    handler(state, {
      update: (id, value) => window.quirky.call('workflow.update', { token, id, value }),
      act: (id) => window.quirky.call('workflow.act', { token, id }),
      resize: (height) => window.quirky.call('workflow.resize', { token, height })
    })
  })
  void window.quirky.call('workflow.ready', {}).catch(stop)
  return stop
}

export function invoke(id, input) {
  return window.quirky.commands.invoke(id, input)
}

export function registerView(version, capture, restore) {
  window.quirky.view?.(version, capture, restore)
}

export function onPanelCommand(handler) {
  return window.quirky.on('panel-command', ({ command, selection, presentation }) =>
    handler(command, selection, presentation)
  )
}

export function onCaptureReview(handler) {
  return window.quirky.on('capture-review', ({ captureId }) => handler(captureId))
}

export function captureDestination() {
  return window.quirky.call('captures.available', {}).catch(() => null)
}

export function offerCapture(offer) {
  return window.quirky.call('captures.offer', offer).then(
    () => true,
    () => false
  )
}

export function openAgentSession(target) {
  const call = window.quirky?.call
  if (typeof call !== 'function') {
    return Promise.resolve(false)
  }
  return call('agentSessions.open', target).then(
    (value) => value === true,
    () => false
  )
}

function onTopic(name, handler) {
  return window.quirky.on('publish', ({ topic }) => {
    if (topic === name) {
      handler()
    }
  })
}

export function onPanelShown(handler) {
  return onTopic('quirky.shown', handler)
}

export function onPanelHidden(handler) {
  return onTopic('quirky.hidden', handler)
}

export function onPanelResync(handler) {
  return onTopic('quirky.resync', handler)
}

export function closePanel() {
  window.quirky.close?.()
}

export function onPanelSlot(handler) {
  return window.quirky.on(
    'panel-slot',
    ({ slotId, projectKey, groupId, workspaceKey, resourceId }) =>
      handler({ slotId, projectKey, groupId, workspaceKey, resourceId })
  )
}
