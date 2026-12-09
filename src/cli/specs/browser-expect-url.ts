import type { CommandSpec } from '../args'

// These change the page or its stored state and can check its URL first. `exec` stays out because
// one raw batch can navigate and retarget past any check; settings and tab commands name no resource.
const EXPECT_URL_COMMANDS = new Set([
  'back',
  'check',
  'clear',
  'click',
  'dblclick',
  'dialog accept',
  'dialog dismiss',
  'download',
  'drag',
  'eval',
  'fill',
  'find',
  'focus',
  'forward',
  'goto',
  'hover',
  'inserttext',
  'keypress',
  'mouse click',
  'mouse down',
  'mouse move',
  'mouse up',
  'mouse wheel',
  'reload',
  'scroll',
  'scrollintoview',
  'select',
  'select-all',
  'storage local clear',
  'storage local set',
  'storage session clear',
  'storage session set',
  'type',
  'uncheck',
  'upload'
])

/** Marks browser mutation commands as taking `--expect-url`. */
export function withBrowserExpectUrlFlag(specs: CommandSpec[]): CommandSpec[] {
  return specs.map((spec) =>
    EXPECT_URL_COMMANDS.has(spec.path.join(' '))
      ? { ...spec, allowedFlags: [...spec.allowedFlags, 'expect-url'] }
      : spec
  )
}
