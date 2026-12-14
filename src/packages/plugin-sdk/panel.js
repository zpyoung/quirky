export function invoke(id, input) {
  return window.quirky.commands.invoke(id, input)
}

export function registerView(version, capture, restore) {
  window.quirky.view?.(version, capture, restore)
}

export function onPanelCommand(handler) {
  return window.quirky.on('panel-command', ({ command, selection }) => handler(command, selection))
}

export function onPanelSlot(handler) {
  return window.quirky.on('panel-slot', ({ slotId, projectKey, groupId }) =>
    handler({ slotId, projectKey, groupId })
  )
}
