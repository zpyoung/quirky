import { isAgentInjectingInput } from './agent-input-injection'

type GuestEscapeTarget = { browserPageId: string; renderer: Electron.WebContents }

// A focused page keeps its keys, so Quirky modes over it (like Find) never see Escape.
export function setupGuestEscapeForwarding(args: {
  guest: Electron.WebContents
  resolveTarget: () => GuestEscapeTarget | null
}): () => void {
  const { guest, resolveTarget } = args
  const handler = (_event: Electron.Event, input: Electron.Input): void => {
    if (
      input.type !== 'keyDown' ||
      input.key !== 'Escape' ||
      input.isAutoRepeat ||
      input.meta ||
      input.control ||
      input.alt ||
      input.shift ||
      // Agent-injected keys must not end the user's modes.
      isAgentInjectingInput(guest)
    ) {
      return
    }
    const target = resolveTarget()
    if (!target || target.renderer.isDestroyed()) {
      return
    }
    target.renderer.send('browser:guestEscape', { browserPageId: target.browserPageId })
  }
  guest.on('before-input-event', handler)
  return () => {
    try {
      guest.off('before-input-event', handler)
    } catch {
      // The guest may already be destroyed.
    }
  }
}
