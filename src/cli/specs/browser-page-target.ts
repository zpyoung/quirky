import type { CommandSpec } from '../args'

const NOT_PAGE_TARGETED = new Set([
  'open-url',
  'tab list',
  'tab current',
  'tab create',
  'tab focus',
  'tab move',
  'tab pin',
  'tab unpin',
  'tab profile list',
  'tab profile create',
  'tab profile delete',
  'browser identity get',
  'browser identity set'
])

export function withBrowserPageTarget(specs: CommandSpec[]): CommandSpec[] {
  return specs.map((spec) =>
    NOT_PAGE_TARGETED.has(spec.path.join(' ')) ? spec : { ...spec, browserPageTarget: true }
  )
}
