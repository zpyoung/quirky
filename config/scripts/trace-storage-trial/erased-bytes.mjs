import { filesHolding } from './store-conformance.mjs'
import { openStoredTrajectory } from './stored-trajectory.mjs'

const TEXTS_LOOKED_FOR = 200

/**
 * Erases one project and looks for its identifiers in the store's files after each step that could
 * remove them. A compressed copy isn't found, so this can only convict.
 */
export async function findErasedBytes({ open, folder, set, diskBytes }) {
  const [, erased] = set.projects
  const others = new Set(set.projects.flatMap(({ names }, index) => (index === 1 ? [] : names)))
  const texts = erased.names
    .filter((name) => name.startsWith('fp:') && !others.has(name))
    .slice(0, TEXTS_LOOKED_FOR)
  const stages = {}
  const look = (stage) => {
    const files = filesHolding(folder, texts)
    stages[stage] = { files, diskBytes: diskBytes() }
  }
  const start = async () => {
    const engine = await open()
    return { engine, store: await openStoredTrajectory(engine) }
  }
  let { engine, store } = await start()
  for (const batch of [...set.imported, ...set.live]) {
    await store.accept(batch)
  }
  look('beforeTheErase')
  const { project, host } = erased.scope
  const where = `project = '${project}' and host = '${host}'`
  await engine.remove([
    ['events', where],
    ['deliveries', where]
  ])
  look('afterTheDelete')
  await engine.reclaim()
  look('afterTheDocumentedReclaim')
  await store.close()
  look('afterClosing')
  ;({ engine, store } = await start())
  await engine.reclaim()
  await store.close()
  look('afterARestartAndAnotherReclaim')
  return { textsLookedFor: texts.length, stages }
}
