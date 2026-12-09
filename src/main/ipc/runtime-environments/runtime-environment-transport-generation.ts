const generationByEnvironment = new Map<string, number>()
const retirementListeners = new Map<string, Set<() => void>>()
const MAX_TRACKED_ENVIRONMENTS = 512
let generationSequence = 0
let evictedGeneration = 0

export function getRuntimeEnvironmentTransportGeneration(environmentId: string): number {
  return generationByEnvironment.get(environmentId) ?? evictedGeneration
}

export function advanceRuntimeEnvironmentTransportGeneration(environmentId: string): void {
  const generation = ++generationSequence
  generationByEnvironment.set(environmentId, generation)
  while (generationByEnvironment.size > MAX_TRACKED_ENVIRONMENTS) {
    const oldest = generationByEnvironment.keys().next()
    if (oldest.done) {
      break
    }
    evictedGeneration = Math.max(evictedGeneration, generationByEnvironment.get(oldest.value) ?? 0)
    generationByEnvironment.delete(oldest.value)
  }
  const retired = retirementListeners.get(environmentId)
  retirementListeners.delete(environmentId)
  if (retired) {
    for (const listener of retired) {
      listener()
    }
  }
}

export function watchRuntimeEnvironmentTransportRetirement(
  environmentId: string,
  listener: () => void
): () => void {
  const listeners = retirementListeners.get(environmentId) ?? new Set<() => void>()
  retirementListeners.set(environmentId, listeners)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && retirementListeners.get(environmentId) === listeners) {
      retirementListeners.delete(environmentId)
    }
  }
}

export function _getRuntimeEnvironmentTransportGenerationCacheSize(): number {
  return generationByEnvironment.size
}
