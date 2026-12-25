import { invoke } from '@quirky/plugin-sdk/panel'

/** What the agents of this project are called and which can be started, for every part of the presets. */
export function createPresetAgents({ state }, changed) {
  /** Kept when an agent goes, so an earlier result still says its name. */
  const names = new Map()
  let options = null
  let isFailed = false
  let turn = 0

  return {
    /** Null until it was read. */
    options: () => options,
    isFailed: () => isFailed,
    isKnown: (id) => names.has(id),
    nameOf: (id) => names.get(id) ?? id,
    learn(rows) {
      for (const { step, agentName } of rows) {
        if (step.kind === 'agent' && agentName) {
          names.set(step.agent, agentName)
        }
      }
    },
    async load() {
      const asked = ++turn
      const reply = await invoke('starts.options', { projectKey: state.key }).catch(() => null)
      if (turn !== asked) {
        return
      }
      isFailed = !reply?.ok
      if (reply?.ok) {
        options = reply.value
        for (const { id, label } of options.agents) {
          names.set(id, label)
        }
      }
      changed()
    },
    forget() {
      turn += 1
      options = null
      isFailed = false
      names.clear()
    }
  }
}
