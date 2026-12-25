import { recordKind } from './capture-description.js'

const KINDS = { snippet: 'Text snippet', chat: 'Part of a chat', artifact: 'Artifact' }

const LEFT_OUT = {
  binary: '{count} not text',
  generated: '{count} generated',
  secret: '{count} may hold secrets',
  oversized: '{count} too large',
  link: '{count} reached through a link',
  unsupported: '{count} not a regular file',
  other: '{count} not readable'
}

/** Whether the owning host can make an exact copy, as far as the row itself tells. */
export function isCopyable({ source, excerpt }) {
  switch (source.kind) {
    case 'project-path':
    case 'workspace-path':
    case 'snippet':
      return true
    case 'chat':
    case 'artifact':
      return Boolean(excerpt)
    case 'record':
      return (
        source.pluginKey === 'quirky.issues' && ['issue', 'decision'].includes(source.recordType)
      )
    default:
      return false
  }
}

/** How many files a folder is copied without, and the count for each reason. */
export function leftOut(omitted, { t, language }) {
  const counts = new Map()
  for (const [reason, count] of Object.entries(omitted)) {
    const known = Object.hasOwn(LEFT_OUT, reason) ? reason : 'other'
    counts.set(known, (counts.get(known) ?? 0) + count)
  }
  return {
    count: [...counts.values()].reduce((sum, count) => sum + count, 0),
    reasons: new Intl.ListFormat(language, { type: 'unit' }).format(
      Object.keys(LEFT_OUT)
        .filter((reason) => counts.has(reason))
        .map((reason) => t(LEFT_OUT[reason], { count: counts.get(reason) }))
    )
  }
}

const IN_GIT = new Map([
  [true, 'Working files in {place}, different from the last commit'],
  [false, 'Working files in {place}, same as the last commit'],
  [null, 'Working files in {place}']
])

function placeText({ source, revision, workspaceName }, t) {
  const { kind, record, uncommitted } = source
  if (record) {
    return t(recordKind(record.type))
  }
  if (KINDS[kind]) {
    return t(KINDS[kind])
  }
  const place = workspaceName ?? t('a workspace that is gone')
  return t(revision.startsWith('folder:') ? 'Files in {place}' : IN_GIT.get(uncommitted), { place })
}

function linesText({ source: { lines } }, t) {
  if (!lines) {
    return null
  }
  const { start, end } = lines
  return start === end ? t('Line {start}', { start }) : t('Lines {start}–{end}', { start, end })
}

/** A paired device only gets the dates. */
export function copyFacts(copy, { t, language }) {
  const time = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' })
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium' })
  return [
    ...(copy.source ? [linesText(copy, t), placeText(copy, t)] : []),
    t('Copied {date}', { date: time.format(copy.capturedAt) }),
    copy.state === 'kept'
      ? t("Kept until {date}, later if it's opened again", { date: date.format(copy.expiresAt) })
      : null
  ].filter(Boolean)
}

/** Why nobody can use it any more, or null while they can. */
export const copyProblem = ({ state }) =>
  ({
    expired: 'This copy has expired, so nothing can use it.',
    deleted: 'This copy was deleted, so nothing can use it.',
    withdrawn: 'This copy is no longer allowed. To use this again, save a new copy.'
  })[state] ?? null

const counted = (count, one, many, values, t) => t(count === 1 ? one : many, { ...values, count })

/** Who asked for the text. That doesn't say that an agent got it. */
export function openedFor({ uses, usedBy }, { t, language }) {
  const { loops, runs } = usedBy
  if (loops + runs === 0) {
    return t('Not opened yet')
  }
  const names = (kind) =>
    Map.groupBy(
      (uses ?? []).filter((use) => use.kind === kind),
      ({ name }) => name
    )
  const named = [
    ...[...names('loop')].map(([name, all]) =>
      counted(all.length, 'loop “{name}”', '{count} loops named “{name}”', { name }, t)
    ),
    ...[...names('pipeline-run')].map(([name, all]) =>
      counted(all.length, 'a run of “{name}”', '{count} runs of “{name}”', { name }, t)
    )
  ]
  const unnamed = loops + runs - (uses?.length ?? 0)
  const places = uses
    ? [...named, ...(unnamed > 0 ? [t('{count} more', { count: unnamed })] : [])]
    : [
        ...(loops > 0 ? [counted(loops, '1 loop', '{count} loops', {}, t)] : []),
        ...(runs > 0 ? [counted(runs, '1 pipeline run', '{count} pipeline runs', {}, t)] : [])
      ]
  return t('Opened for {places}', { places: new Intl.ListFormat(language).format(places) })
}
