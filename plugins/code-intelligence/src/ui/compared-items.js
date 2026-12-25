/** The children of a change: both versions, the steps it touches and what stays unclear. */
export function changeChildren(item, add) {
  const { change } = item
  const { before, after, outcomes, outcomesOmitted, start } = change
  const { risks, unknowns, unknownsOmitted, tests } = change
  const evidence = (label, name, fields = {}) =>
    add(item, `${label}:${name}`, { kind: 'evidence', label, ...fields })
  const side = (name) => add(item, name, { kind: 'side', side: name, change })
  return [
    ...(before || after ? [side('before'), side('after')] : []),
    ...outcomes.map((outcome, at) => add(item, `outcome:${at}`, { kind: 'outcome', outcome })),
    ...(outcomesOmitted > 0
      ? [evidence('outcomes_omitted', 'all', { count: outcomesOmitted })]
      : []),
    ...risks.map((code) => evidence('risk', code, { code })),
    ...unknowns.map(({ reason, name }, at) => evidence('unknown', at, { code: reason, name })),
    ...(unknownsOmitted > 0
      ? [evidence('unknowns_omitted', 'all', { count: unknownsOmitted })]
      : []),
    ...(tests > 0 ? [evidence('tests', 'all', { count: tests })] : []),
    // From here on, the path is the same as one that was searched for.
    ...(start ? [add(item, 'place', { kind: 'place', start })] : [])
  ]
}
