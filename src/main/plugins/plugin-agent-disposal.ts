// What stops following a plugin owner's approvals when that owner shuts down. A leaf module: the
// owner calls it, and what registers here reaches the whole chat runtime.

const disposals = new WeakMap<object, () => void>()

export function onPluginAgentDisposal(owner: object, dispose: () => void): void {
  disposals.set(owner, dispose)
}

export function disposePluginAgents(owner: object): void {
  disposals.get(owner)?.()
  disposals.delete(owner)
}
