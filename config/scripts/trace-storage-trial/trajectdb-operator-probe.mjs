/**
 * The built-in span table and its TRAJECTORY operator, on the smallest inputs that tell answers
 * apart. The adapter uses neither, so a wrong answer here is reported and is not a gate.
 */
const START = 1_796_083_200_000_000_000n

function span(project, trace, step, name, status, operation) {
  return {
    project_id: project,
    trace_id: trace,
    span_id: `${project}-${trace}-${step}`,
    kind: 'TOOL',
    name,
    tool_name: name,
    status,
    tool_args: operation,
    step_index: step,
    start_ns: String(START + BigInt(step) * 1_000_000n),
    end_ns: String(START + BigInt(step) * 1_000_000n + 1000n)
  }
}

const SPANS = [
  span('probe-a', 'same-arguments', 1, 'shell', 'ERROR', 'op-test'),
  span('probe-a', 'same-arguments', 2, 'shell', 'ERROR', 'op-test'),
  span('probe-a', 'other-arguments', 1, 'shell', 'ERROR', 'op-test'),
  span('probe-a', 'other-arguments', 3, 'shell', 'ERROR', 'op-other'),
  span('probe-a', 'longer-name', 1, 'deploy_preview', 'ERROR', 'op-deploy'),
  span('probe-a', 'own-trace', 1, 'fetch', 'ERROR', 'op-fetch'),
  span('probe-a', 'own-trace', 2, 'fetch', 'OK', 'op-fetch'),
  span('probe-a', 'shared-trace', 1, 'fetch', 'ERROR', 'op-fetch'),
  span('probe-a', 'shared-trace', 3, 'fetch', 'OK', 'op-fetch'),
  span('probe-b', 'shared-trace', 2, 'list', 'OK', 'op-list')
]

const traces = (pattern) =>
  `select distinct trace_id as answer from spans where project_id = 'probe-a' and trajectory '${pattern}' order by trace_id`

const CASES = [
  {
    name: 'A failed shell call',
    sql: traces('TOOL(shell, ERROR)'),
    expected: ['other-arguments', 'same-arguments']
  },
  {
    name: 'A repeated failure with the same arguments, by the closest pattern',
    sql: traces('TOOL(shell, ERROR) -> TOOL(shell, ERROR)'),
    expected: ['same-arguments'],
    // A step takes a name and a status. A filter on tool_args picks rows, not steps.
    inexpressible: true
  },
  {
    name: 'A tool named deploy, when only deploy_preview ran',
    sql: traces('TOOL(deploy, ERROR)'),
    expected: []
  },
  {
    name: 'Two adjacent calls, when another project reuses the trace ID',
    sql: traces('TOOL(fetch, ERROR) -> TOOL(fetch, OK)'),
    expected: ['own-trace', 'shared-trace']
  },
  {
    name: 'Pairs with no earlier step before the second, by a correlated subquery on a self-join',
    sql: `select a.span_id as answer from spans a join spans b on a.trace_id = b.trace_id and a.project_id = b.project_id
where a.trace_id = 'same-arguments' and a.step_index = 1 and b.span_id = 'probe-a-same-arguments-2'
  and not exists (select 1 from spans c where c.trace_id = 'same-arguments' and c.step_index < b.step_index)`,
    expected: []
  }
]

export async function probeTrajectoryOperator(service) {
  await service.request('/api/v1/spans/batch', JSON.stringify({ spans: SPANS }))
  const cases = []
  for (const { name, sql, expected, inexpressible = false } of CASES) {
    const actual = (await service.query(sql)).map(({ answer }) => answer)
    cases.push({
      name,
      sql,
      expected,
      actual,
      inexpressible,
      agrees: JSON.stringify(actual) === JSON.stringify(expected)
    })
  }
  await service.query("delete from spans where project_id in ('probe-a', 'probe-b')")
  return cases
}
