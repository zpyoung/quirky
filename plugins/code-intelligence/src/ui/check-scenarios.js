const LINKS = 'explorer.requirements'
/** Pages of 25 links. More of them on one failure would say nothing. */
const MAX_PAGES = 8

const keyOf = ({ path, range }) => JSON.stringify([path, range])

/** Only a person makes an approved scenario out of a link, and only for code that is as it was then. */
const isApproved = ({ scenarioId, link }) =>
  scenarioId !== null && link.status === 'confirmed' && ['step', 'range'].includes(link.kind)

async function linksTo(read, citations, { source: { workspaceId } }) {
  const links = []
  let cursor = null
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = await read(LINKS, {
      workspaceId,
      of: { citations },
      ...(cursor ? { cursor } : {})
    })
    // Without Heimdall, a grant or an index nothing is known, which is no gap in the checks.
    if (answer?.status !== 'ok') {
      return []
    }
    links.push(...answer.links)
    ;({ cursor } = answer)
    if (cursor === null) {
      break
    }
  }
  return links
}

/**
 * The approved scenarios whose linked code each check cites, by the ID of the check. A link says where
 * a scenario lives, and never that it asks for the check.
 */
export async function readCheckScenarios(read, { proposals, generation }) {
  const cited = new Map(
    proposals.flatMap(({ citations }) => citations.map((one) => [keyOf(one), one]))
  )
  if (cited.size === 0) {
    return {}
  }
  const keys = [...cited.keys()]
  const citations = [...cited.values()].map(({ path, range }) => ({ path, range }))
  const links = (await linksTo(read, citations, generation)).filter(isApproved)
  return Object.fromEntries(
    proposals.flatMap((check) => {
      const own = new Set(check.citations.map((one) => keys.indexOf(keyOf(one))))
      const scenarios = new Map(
        links
          .filter((one) => one.cited.some((at) => own.has(at)))
          .map(({ objectiveId, requirementId, scenarioId, title }) => [
            JSON.stringify([objectiveId, scenarioId]),
            { objectiveId, requirementId, scenarioId, title }
          ])
      )
      return scenarios.size > 0 ? [[check.id, [...scenarios.values()]]] : []
    })
  )
}
