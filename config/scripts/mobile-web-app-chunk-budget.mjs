/**
 * Scripts emitted at every prefix of the sorted route key list, and the route each prefix added.
 *
 * A chunk is emitted per distinct set of importers, not per route, so a route's marginal cost is
 * what it fails to share rather than what it weighs. The measured prefixes were built with
 * `routes.slice(0, n)` after merging the workspace updates; the full tree emitted 141 scripts.
 */
export const MOBILE_WEB_APP_BUNDLE_SCRIPT_SWEEP = [
  ['./_layout.tsx', 5],
  ['./h/[hostId]/[...page].tsx', 8],
  ['./h/[hostId]/accounts.tsx', 12],
  ['./h/[hostId]/agent-history/[worktreeId].tsx', 20],
  ['./h/[hostId]/edit.tsx', 28],
  ['./h/[hostId]/files/[worktreeId].tsx', 33],
  ['./h/[hostId]/files/preview/[worktreeId].tsx', 41],
  ['./h/[hostId]/history/[worktreeId].tsx', 44],
  ['./h/[hostId]/index.tsx', 55],
  ['./h/[hostId]/pr/[worktreeId].tsx', 56],
  ['./h/[hostId]/review/[worktreeId].tsx', 65],
  ['./h/[hostId]/session/[worktreeId].tsx', 98],
  ['./h/[hostId]/source-control/[worktreeId].tsx', 100],
  ['./h/[hostId]/tasks.tsx', 114],
  ['./h/[hostId]/workstream-docs/[workstreamId].tsx', 123],
  ['./h/[hostId]/workstream/[workstreamId].tsx', 137],
  ['./h/_layout.tsx', 141]
]

const sweptScripts = MOBILE_WEB_APP_BUNDLE_SCRIPT_SWEEP.map(([, scripts]) => scripts)

/** What each route after the first cost, which is the spread the envelope is an upper bound of. */
export const MOBILE_WEB_APP_BUNDLE_ROUTE_SCRIPT_SPREAD = sweptScripts
  .slice(1)
  .map((scripts, index) => scripts - sweptScripts[index])

/**
 * How far above the measurement the envelope sits, and the only slack a refactor gets.
 *
 * Measured, not chosen, and per head rather than cumulative: at 8, 10, 12 and 14 routes the head
 * that wrote the old `4r + 16` read 32, 43, 61 and 69, and one refactor with no route added moved
 * the 12-route prefix by four (61 to 57). Four is the worst step a refactor alone has cost. The
 * sweep before this branch read 34, 40, 58 and 71 and this head reads 34, 40, 59 and 75: four at
 * 14 routes, from main's own drift plus the server-workspace modules this head adds. A head
 * between them read 77 there, six past that sweep, and re-measured rather than fitting inside the
 * margin, which is what a step past four is meant to force.
 * Summing the steps instead would grow this number every head and loosen the fence for free.
 */
export const MOBILE_WEB_APP_BUNDLE_SCRIPT_MARGIN = 4

/**
 * How many scripts the page may be cut into, for a given number of routes.
 *
 * Anchored on the sweep above rather than fitted to the route count, because the count is not a
 * function of the route count alone: `4r + 16` was a guess at break-even and its slack ran from 17
 * at one route to 4 at thirteen, so it was a near-miss exactly where the tree actually sits. This
 * is the measurement plus the margin at the swept tree, growing by the worst route the sweep saw
 * for every route past it — a route cannot breach it without costing more than any route measured.
 *
 * Flat below the swept length, which is the whole sweep's upper bound too: the count rises with the
 * prefix, so one number above its top row is above every row. The fence is only ever asked about
 * the real tree, and routes are only ever added.
 *
 * Two-sided in the test beside it. An envelope more than the margin above the build is a fence
 * nobody re-derived, and it fails there rather than surviving as headroom for a bump.
 *
 * The route count stays the only term. A deferred engine belongs inside one artifact and costs one
 * script: C7.10 item B first reached mermaid with `import('mermaid')`, which emitted 103 more
 * because mermaid lazily imports each of its own diagram types, and a second term admitting those
 * would have raised this fence far enough to admit any split at all. The build test's control is
 * what holds that line.
 *
 * This is the ceiling that catches a split running away; MOBILE_WEB_APP_BUNDLE_MAX_ENTRY_BYTES
 * below is the one that catches it collapsing, and it is the real budget of the two.
 */
export function mobileWebAppBundleMaxChunks(routeCount) {
  const beyondTheSweep = Math.max(0, routeCount - MOBILE_WEB_APP_BUNDLE_SCRIPT_SWEEP.length)
  return (
    sweptScripts.at(-1) +
    MOBILE_WEB_APP_BUNDLE_SCRIPT_MARGIN +
    Math.max(...MOBILE_WEB_APP_BUNDLE_ROUTE_SCRIPT_SPREAD) * beyondTheSweep
  )
}
