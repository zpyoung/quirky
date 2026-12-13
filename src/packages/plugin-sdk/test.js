export async function preparePlugin(plugin, commands, events = []) {
  const handlers = new Map()
  const listeners = new Map()
  let open = true
  await plugin.prepare({
    on(name, handler) {
      if (!open || !events.includes(name) || listeners.has(name) || typeof handler !== 'function') {
        throw new Error('Invalid event registration')
      }
      listeners.set(name, handler)
    },
    command(id, handler) {
      if (!open || !commands.includes(id) || handlers.has(id) || typeof handler !== 'function') {
        throw new Error(`Invalid command registration for ${id}`)
      }
      handlers.set(id, handler)
    }
  })
  open = false
  if (handlers.size !== commands.length) {
    throw new Error('Missing command handler')
  }
  if (listeners.size !== events.length) {
    throw new Error('Missing event handler')
  }
  const invoke = async (id, context, input) => {
    const handler = handlers.get(id)
    if (!handler) {
      throw new Error(`Unknown command ${id}`)
    }
    return handler(context, input)
  }
  invoke.emit = async (event, context, payload) => {
    const listener = listeners.get(event)
    if (!listener) {
      throw new Error('Unknown event')
    }
    return listener(context, payload)
  }
  return invoke
}
