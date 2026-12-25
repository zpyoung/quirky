import { changeItemText } from './change-wording.js'

export const TRANSPORT_NAMES = {
  'electron-ipc': 'IPC channel',
  'electron-push': 'Window message',
  'preload-bridge': 'Preload bridge',
  'runtime-rpc': 'Runtime method',
  event: 'Event',
  'plugin-command': 'Plugin command',
  'plugin-request': 'Plugin request',
  'plugin-export': 'Plugin export',
  'plugin-job': 'Plugin job'
}

const SURFACE_NAMES = {
  mobile: 'Mobile app',
  preload: 'Preload scripts',
  'desktop-renderer': 'Desktop windows',
  cli: 'Command line',
  runtime: 'Runtime',
  'desktop-main': 'Main process',
  shared: 'Shared code',
  other: 'Other code'
}
export const SURFACES = Object.keys(SURFACE_NAMES)

export function surfaceName(t, surface) {
  return surface.startsWith('plugin:')
    ? t('Plugin {name}', { name: surface.slice('plugin:'.length) })
    : t(SURFACE_NAMES[surface] ?? surface)
}

const STEP_VERBS = {
  call: 'Calls',
  may_dispatch: 'Sends to',
  callback: 'Hands over',
  queued: 'Queues',
  declaration: 'Declares',
  reference: 'Refers to'
}

const STATUS_NAMES = {
  candidate: 'Likely',
  ambiguous: 'One of several',
  dynamic: 'Only known when it runs',
  unresolved: 'Not in this index'
}

const TOO_MANY = 'There are more than the {count} shown here. Start from one of them to go on.'
const TOO_SLOW = 'This took too long, so something can be missing.'
const INDEX_GONE = 'This index was replaced. Search again to use the current one.'
const LOST = "Couldn't reach Code Intelligence. Close and open this again to retry."
const NOTES = {
  choose: '{count} places answer this name. Open the one to follow.',
  no_handler: 'The index has no code that answers this.',
  no_used_by: 'The index has nothing that uses this.',
  no_leads_to: 'The index has nothing that this leads to.',
  dynamic_calls: 'Calls that are only known when the code runs: {count}.',
  nodes: TOO_MANY,
  matches: TOO_MANY,
  time: TOO_SLOW,
  source_bytes: TOO_SLOW,
  index_coverage: 'The index leaves out some files, so something can be missing.',
  generation_unavailable: INDEX_GONE,
  answer_changed: INDEX_GONE,
  cursor_of_another_question: INDEX_GONE
}

/** A constant is known by where it is, `path#symbol`. The name itself says more. */
const shortName = (name) => name.replace(/^.+\.[cm]?[jt]sx?#/, '')

function placeName({ path, symbol }) {
  return symbol ?? path.slice(path.lastIndexOf('/') + 1)
}

function handlerText({ handler, parent }, t) {
  const { site, status } = handler
  return {
    name: site ? placeName(site) : t('Unknown handler'),
    about: [
      ...(site ? [site.path, surfaceName(t, site.surface)] : []),
      ...(status in STATUS_NAMES ? [t(STATUS_NAMES[status])] : []),
      ...(site ? [] : [shortName(parent.capability.name)])
    ]
  }
}

function stepText({ step, cycle }, t) {
  const { site, target, via, kind, status, effects, candidates, stop } = step
  const name = site ? placeName(site) : (target ?? via?.name ?? candidates[0]?.symbol)
  return {
    name: name ? shortName(name) : t('Unknown code'),
    about: [
      ...(kind in STEP_VERBS ? [t(STEP_VERBS[kind])] : []),
      ...(via?.name ? [`${t(TRANSPORT_NAMES[via.transport])} ${shortName(via.name)}`] : []),
      ...(site ? [site.path, surfaceName(t, site.surface)] : []),
      ...(status in STATUS_NAMES ? [t(STATUS_NAMES[status])] : []),
      ...(cycle ? [t('Already on this path')] : []),
      ...(stop === 'test' ? [t('Test')] : []),
      ...(site ? [] : candidates.map(({ path, symbol }) => (symbol ? `${path} ${symbol}` : path))),
      ...(effects.length > 0
        ? [t('Side effects: {names}', { names: effects.map(({ name: one }) => one).join(', ') })]
        : [])
    ]
  }
}

function capabilityText({ capability }, t) {
  const { transport, name, provider, version, answers, usedFrom, path } = capability
  return {
    name: shortName(name),
    about: [
      t(TRANSPORT_NAMES[transport]),
      ...(provider ? [version ? `${provider} v${version}` : provider] : []),
      ...(path ? [path] : []),
      ...(answers > 1 ? [t('{count} places answer it', { count: answers })] : []),
      ...(usedFrom?.length > 0
        ? [
            t('Used from: {surfaces}', {
              surfaces: usedFrom.map((one) => surfaceName(t, one)).join(', ')
            })
          ]
        : [])
    ]
  }
}

/** What an item says in both views. Screen readers get the same words as everyone else. */
export function textOf(item, t) {
  switch (item.kind) {
    case 'group':
      return {
        name: item.group.name,
        about: [t(item.group.kind === 'plugin' ? 'Plugin' : 'Subsystem')]
      }
    case 'capability':
      return capabilityText(item, t)
    case 'handler':
      return handlerText(item, t)
    case 'place':
      return { name: placeName(item.start), about: [item.start.path] }
    case 'path':
      return { name: t(item.direction === 'used_by' ? 'Used by' : 'Leads to'), about: [] }
    case 'step':
      return stepText(item, t)
    case 'source': {
      const { path, range } = item.citation
      return { name: `${path}:${range[0]}`, about: [t('Source')] }
    }
    case 'more':
      return { name: t('Load more'), about: [] }
    default:
      return (
        changeItemText(item, t) ?? { name: t(NOTES[item.code] ?? LOST, item.values), about: [] }
      )
  }
}
