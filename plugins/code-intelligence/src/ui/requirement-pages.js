import { gapText } from './requirement-wording.js'

const LINKS = 'explorer.requirements'
const PROOF = 'explorer.gaps'
/** Pages of 25 objectives, which come newest first. */
const OBJECTIVE_PAGES = 4
const MINUTE_MS = 60_000

/** One row for each scenario that the links of a step belong to. */
function rowsOfStep(links) {
  const groups = new Map()
  for (const one of links) {
    const id = JSON.stringify([one.objectiveId, one.scenarioId ?? one.requirementId])
    groups.set(id, [...(groups.get(id) ?? []), one])
  }
  return [...groups].map(([id, own]) => {
    const [{ objectiveId, requirementId, scenarioId, title }] = own
    // One step can have a link that holds beside one that was rejected.
    const best = ['confirmed', 'proposed'].map((status) =>
      own.find(({ link }) => link.status === status)
    )
    const { status, reason } = (best.find(Boolean) ?? own[0]).link
    return {
      is: 'link',
      id,
      objectiveId,
      requirementId,
      scenarioId,
      title,
      status,
      reason,
      links: own.map((one) => one.link),
      linksOmitted: 0,
      whole: null
    }
  })
}

/** The objective of this workspace that says most, or else one that still runs. */
function preferred(objectives, workspaceId) {
  const here = objectives.filter((one) => one.workspaceId === workspaceId)
  return (
    here.find(({ status, ended }) => status === 'approved' && !ended) ??
    here.find(({ ended }) => !ended) ??
    here[0] ??
    objectives.find(({ ended }) => !ended) ??
    objectives[0]
  ).objectiveId
}

const empty = (gap) => ({
  objectives: [],
  objectivesLeft: false,
  gap,
  approval: null,
  verification: null,
  compared: null,
  counts: null,
  rows: [],
  cursor: null,
  histories: [],
  otherReviews: [],
  generationId: null,
  otherIndex: false,
  limits: [],
  isCurrent: false,
  objectivesOmitted: 0
})

/** The time is shown in minutes, and a new second alone is no reason to draw the list again. */
const inMinutes = ({ asOfMs, ...verification }) => ({
  ...verification,
  asOfMs: asOfMs === null ? null : asOfMs - (asOfMs % MINUTE_MS)
})

/** A row with the verdict on its requirement and the changes near its links, as one answer has them. */
function provenRow(row, answer) {
  const { objectiveId, approvalRevision, requirements, changes, verification, compared } = answer
  const {
    requirementId,
    changeIds,
    unresolvedChangeIds,
    changesOmitted,
    linkedCodeCompared,
    ...own
  } = row
  const cited = (ids) => ids.flatMap((id) => changes[id] ?? [])
  return {
    ...own,
    requirementId,
    scope: { objectiveId, approvalRevision },
    evidence: {
      proof: requirements[requirementId] ?? null,
      verification: inMinutes(verification),
      compared,
      changed: cited(changeIds),
      unresolved: cited(unresolvedChangeIds),
      changesOmitted,
      linkedCodeCompared
    }
  }
}

function pageFrom(answer, before, { show, index }) {
  const { approvalRevision, changePending, sourceChanged, complete, generation, limits } = answer
  const known = {
    gap: null,
    cursor: answer.cursor,
    generationId: generation?.id ?? null,
    otherIndex: generation !== null && index === null,
    limits,
    objectivesOmitted: answer.objectivesOmitted ?? 0
  }
  if (show === 'step') {
    const links = [...(before?.links ?? []), ...answer.links]
    return { ...empty(null), ...known, links, rows: rowsOfStep(links) }
  }
  return {
    ...empty(null),
    ...known,
    approval: { approvalRevision, changePending, sourceChanged, complete },
    verification: inMinutes(answer.verification),
    compared: answer.compared,
    counts: answer.counts ?? null,
    rows: [...(before?.rows ?? []), ...answer.obligations.map((row) => provenRow(row, answer))]
  }
}

/** What an answer about proof is asked for: one index, or both versions of a comparison. */
export const versionsOf = ({ comparison, workspaceId, index }) =>
  comparison === null
    ? { workspaceId, ...(index ? { generationId: index.generationId } : {}) }
    : { contextId: comparison }

async function readObjectives(read, workspaceId) {
  const objectives = []
  let cursor = null
  let complete = true
  for (let at = 0; at < OBJECTIVE_PAGES; at += 1) {
    const answer = await read(LINKS, { workspaceId, ...(cursor ? { cursor } : {}) })
    if (!answer) {
      return null
    }
    if (answer.status !== 'ok') {
      return { objectives: [], gap: answer.reason }
    }
    objectives.push(...answer.objectives)
    ;({ cursor, complete } = answer)
    if (cursor === null) {
      break
    }
  }
  return { objectives, gap: null, objectivesLeft: cursor !== null || !complete }
}

const obligationIn = ({ obligations }, { requirementId, scenarioId }) =>
  obligations.find(
    (one) =>
      one.scenarioId === scenarioId && (scenarioId !== null || one.requirementId === requirementId)
  )

/** Reads as many rows as are on the screen, one page more, or as far as the one that is sought. */
async function readRows(read, objectiveId, asked) {
  const { show, of, wanted, workspaceId, sought } = asked
  if (show === 'step' && !of) {
    return empty('nothing_selected')
  }
  const [command, question] =
    show === 'step'
      ? [LINKS, { workspaceId, of }]
      : [PROOF, { ...versionsOf(asked), of: { objectiveId }, show }]
  let found = null
  let hasRestarted = false
  for (;;) {
    const cursor = found?.cursor
    const answer = await read(command, { ...question, ...(cursor ? { cursor } : {}) })
    if (!answer) {
      return null
    }
    const isOld = answer.status === 'stale' || (cursor && answer.current === false)
    if (isOld && !hasRestarted) {
      // Pages of two approvals or two indexes don't fit together, so the list starts over once.
      hasRestarted = true
      found = null
      continue
    }
    if (answer.status !== 'ok') {
      return empty(answer.reason)
    }
    found = pageFrom(answer, found, asked)
    const isThere = !sought || obligationIn({ obligations: found.rows }, sought)
    if (found.cursor === null || (found.rows.length >= wanted && isThere)) {
      return found
    }
  }
}

/**
 * The objectives of the workspace and the rows of the chosen one. `read` answers null once nobody
 * waits for it any more, and then everything here does.
 */
export async function readPage(read, asked, checkIndex) {
  const { workspaceId, show } = asked
  const listed = await readObjectives(read, workspaceId)
  if (!listed) {
    return null
  }
  const { objectives, objectivesLeft, gap } = listed
  if (gap !== null || objectives.length === 0) {
    return { ...empty(gap === null ? 'no_objectives' : gap), objectives, chosen: asked.chosen }
  }
  const isListed = (id) => objectives.some(({ objectiveId }) => objectiveId === id)
  // An older objective can still be asked for by its ID.
  const isOlder = objectivesLeft && asked.chosen !== null && !isListed(asked.chosen)
  let chosen = isOlder || isListed(asked.chosen) ? asked.chosen : preferred(objectives, workspaceId)
  let found = await readRows(read, chosen, asked)
  if (isOlder && found?.gap === 'offline') {
    // The host refuses to name an objective that is gone.
    chosen = preferred(objectives, workspaceId)
    found = await readRows(read, chosen, { ...asked, sought: null })
  }
  if (!found) {
    return null
  }
  // Only an index of the files as they are now can show that nothing is left to do.
  const isBare = show === 'attention' && found.gap === null && found.rows.length === 0
  const isCurrent = isBare && asked.index !== null && (await checkIndex())
  const named = isListed(chosen) ? objectives : [...objectives, { objectiveId: chosen }]
  return { ...found, isCurrent, objectives: named, objectivesLeft, chosen }
}

export const noWorkspace = () => ({ ...empty('no_workspace'), chosen: null })

/** The requirement behind a row of a step, which only names it. */
async function readWhole(read, row, asked, t) {
  const { objectiveId, requirementId, scenarioId } = row
  const answer = await read(PROOF, {
    ...versionsOf(asked),
    of: { objectiveId, requirementId, ...(scenarioId === null ? {} : { scenarioId }) }
  })
  if (!answer) {
    return null
  }
  const found = answer.status === 'ok' ? obligationIn(answer, row) : null
  return found
    ? { ...row, whole: provenRow(found, answer) }
    : { ...row, problem: gapText(answer.reason ?? 'requirement_unknown', t) }
}

/** Names the review that decides now. Beside another one, the others have to be read again. */
export const reviewOf = ({ scope, requirementId, evidence }) =>
  JSON.stringify([
    scope.objectiveId,
    scope.approvalRevision,
    requirementId,
    evidence.proof?.evidenceId
  ])

async function readOtherReviews(read, { scope, requirementId, evidence }, { workspaceId, index }) {
  const { objectiveId } = scope
  if (evidence.proof.history) {
    return { history: evidence.proof.history }
  }
  // Other reviews are the same for every version that is compared.
  const answer = await read(PROOF, {
    ...versionsOf({ comparison: null, workspaceId, index }),
    of: { objectiveId, requirementId }
  })
  return answer && { history: answer.requirements?.[requirementId]?.history ?? null }
}

/** Adds what is open and wasn't read yet: whole requirements, decisions on links and other reviews. */
export async function readDetails(read, page, asked, t) {
  const { opened, openHistories, openReviews } = asked
  const rows = []
  for (const row of page.rows) {
    const isMissing = row.is === 'link' && opened.has(row.id) && !row.whole
    const shown = isMissing ? await readWhole(read, row, asked, t) : row
    if (!shown) {
      return null
    }
    rows.push(shown)
  }

  const links = new Set(rows.flatMap((row) => (row.whole ?? row).links).map(({ linkId }) => linkId))
  const histories = []
  for (const linkId of openHistories) {
    if (!links.has(linkId)) {
      continue
    }
    const known = page.histories.find(([id]) => id === linkId)
    const answer = known
      ? null
      : await read(LINKS, { workspaceId: asked.workspaceId, of: { linkId } })
    if (!known && !answer) {
      return null
    }
    histories.push(known ?? [linkId, answer.status === 'ok' ? answer.versions : []])
  }

  const otherReviews = new Map()
  for (const row of rows) {
    const whole = row.whole ?? row
    if (!openReviews.has(row.id) || !whole.evidence?.proof) {
      continue
    }
    const review = reviewOf(whole)
    const known = otherReviews.get(review) ?? page.otherReviews.find(([one]) => one === review)?.[1]
    const answer = known ? { history: known } : await readOtherReviews(read, whole, asked)
    if (!answer) {
      return null
    }
    otherReviews.set(review, answer.history)
  }
  return { ...page, rows, histories, otherReviews: [...otherReviews] }
}
