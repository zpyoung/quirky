/**
 * Creates the store behind `stable()`: a module binding's identity-bearing value (a context,
 * collection, or codemirror definition) is created by the first generation that evaluates it,
 * installed or replacement, and handed to every later generation of the same module.
 */
export function createStableValues() {
  /** @type {Map<string, Map<string, { value: unknown }>>} */
  const modules = new Map()

  /**
   * @template T
   * @param {string} id
   * @param {string} name
   * @param {() => T} create runs only when no generation has created this binding yet
   * @returns {T}
   */
  return function stable(id, name, create) {
    let bindings = modules.get(id)
    if (!bindings) {
      bindings = new Map()
      modules.set(id, bindings)
    }
    let entry = bindings.get(name)
    if (!entry) {
      entry = { value: create() }
      bindings.set(name, entry)
    }
    // SAFETY: the entry was created by the same call site, so its value has the type `create` returns.
    return /** @type {T} */ (entry.value)
  }
}
