import { linkedTo } from './stored-event-row.mjs'

// The contract's own identifier rule, plus the separators the rows add.
const LITERAL = /^[A-Za-z0-9][A-Za-z0-9:._|-]{0,400}$/

export function literal(value) {
  if (!LITERAL.test(value)) {
    throw new Error('Not a contract identifier')
  }
  return `'${value}'`
}

export const inScope = ({ project, host }, alias = '') =>
  `${alias}project = ${literal(project)} and ${alias}host = ${literal(host)}`

const onlyValue = (column) =>
  `case when count(distinct ${column}) = 1 then min(${column}) end as ${column}`

const placeOf = (side, other) => `
    case when sum(case when phase <> '${other}' then 1 else 0 end) = 1
      then min(case when phase <> '${other}' then stream end) end as ${side}_stream,
    case when sum(case when phase <> '${other}' then 1 else 0 end) = 1
      then min(case when phase <> '${other}' then sequence end) end as ${side}_at`

const stepsOf = (scope, events) => `with steps as (
  select run, attempt, kind, node, ${['name', 'operation', 'outcome', 'retry_of'].map(onlyValue).join(', ')},${placeOf('start', 'ended')},${placeOf('end', 'started')}
  from ${events}
  where ${inScope(scope)} and kind in ('tool', 'edit', 'check') and replayed = 0
  group by run, attempt, kind, node
)`

function wanted(alias, { type, ...fields }) {
  const conditions = Object.entries(fields).map(
    ([field, value]) => `${alias}.${field} = ${literal(value)}`
  )
  return [`${alias}.kind = ${literal(type)}`, ...conditions].join(' and ')
}

const PAIR =
  'select a.run as run, a.attempt as attempt, a.node as first_node, b.node as second_node'
const SAME_ATTEMPT = 'a.run = b.run and a.attempt = b.attempt'

function pairQuery({ first, second, sameOperation }, join) {
  return `${PAIR}
from steps a join steps b on ${SAME_ATTEMPT}
where ${wanted('a', first)} and ${wanted('b', second)} and ${join}${sameOperation ? ' and a.operation = b.operation' : ''}`
}

/** `next` needs every sequence between the two steps accounted for, and no other step in it. */
function nextQuery(scope, pattern, deliveries) {
  const { first, second, sameOperation } = pattern
  return `, followed as (
  select a.run as run, a.attempt as attempt, a.node as node, a.operation as operation,
    a.end_stream as stream, a.end_at as end_at, min(b.start_at) as next_at
  from steps a join steps b on ${SAME_ATTEMPT} and b.start_stream = a.end_stream
  where ${wanted('a', first)} and b.start_at > a.end_at
  group by a.run, a.attempt, a.node, a.operation, a.end_stream, a.end_at
), unbroken as (
  select f.run as run, f.attempt as attempt, f.node as node
  from followed f join (
    select concat(source, '|', epoch) as stream, sequence from ${deliveries} where ${inScope(scope)}
  ) d on d.stream = f.stream
  where d.sequence >= f.end_at and d.sequence <= f.next_at
  group by f.run, f.attempt, f.node, f.end_at, f.next_at
  having count(*) = f.next_at - f.end_at + 1
)
select f.run as run, f.attempt as attempt, f.node as first_node, b.node as second_node
from followed f
join unbroken u on u.run = f.run and u.attempt = f.attempt and u.node = f.node
join steps b on b.run = f.run and b.attempt = f.attempt
where b.start_stream = f.stream and b.start_at = f.next_at and ${wanted('b', second)}${sameOperation ? ' and b.operation = f.operation' : ''}`
}

/** One query text for every engine. Rows still need `matchesFromRows`. */
export function patternQuery(scope, pattern, { events = 'events', deliveries = 'deliveries' }) {
  const steps = stepsOf(scope, events)
  switch (pattern.kind) {
    case 'call':
      return `${steps}
select s.run as run, s.attempt as attempt, s.node as first_node from steps s where ${wanted('s', pattern.step)}`
    case 'retry':
      return `${steps}
${pairQuery(pattern, 'b.retry_of = a.node')}`
    case 'sequence':
      return `${steps}${
        pattern.gap === 'next'
          ? nextQuery(scope, pattern, deliveries)
          : `
${pairQuery(pattern, 'b.start_stream = a.end_stream and b.start_at > a.end_at')}`
      }`
    case 'loop':
      return `${steps}
select s.run as run, s.attempt as attempt, s.operation as operation, s.node as first_node
from steps s join (
  select r.run as run, r.attempt as attempt, r.operation as operation from steps r
  where ${wanted('r', pattern.step)} and r.operation is not null
  group by r.run, r.attempt, r.operation having count(*) >= ${Number(pattern.atLeast)}
) l on l.run = s.run and l.attempt = s.attempt and l.operation = s.operation
where ${wanted('s', pattern.step)}`
    case 'linked':
      return `select distinct run, attempt from ${events}
where ${inScope(scope)} and kind = 'launch' and linked_to = ${literal(linkedTo({ host: scope.host, ...pattern.parent }))}`
    default:
      throw new Error(`Unknown pattern ${pattern.kind}`)
  }
}

export function matchesFromRows({ kind }, rows) {
  if (kind !== 'loop') {
    return rows.map(({ run, attempt, first_node: first, second_node: second }) => ({
      run,
      attempt,
      nodes: [first, second].filter((node) => typeof node === 'string')
    }))
  }
  const loops = new Map()
  for (const { run, attempt, operation, first_node: node } of rows) {
    const key = JSON.stringify([run, attempt, operation])
    const loop = loops.get(key) ?? { run, attempt, nodes: [] }
    loop.nodes.push(node)
    loops.set(key, loop)
  }
  return [...loops.values()].map((loop) => ({ ...loop, nodes: loop.nodes.sort() }))
}
