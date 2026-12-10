import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'
import { BROWSER_WAIT_DEFAULT_TIMEOUT_MS } from '../../shared/browser-wait-timeout'
import { withBrowserExpectUrlFlag } from './browser-expect-url'
import { withBrowserPageTarget } from './browser-page-target'

const TAB_TYPE_NOTES = [
  'Without --type, or with --type browser, this acts on browser tabs only. Any other --type works on that type of tab (terminal, editor, markdown, chat) or on every type (all), across every workspace unless --worktree is given.',
  'For non-browser types --page and the tab id from `quirky tab list --type all` are the same thing; tab create opens browser tabs only.'
]

const browserBasicSpecs: CommandSpec[] = [
  {
    path: ['extension', 'list'],
    summary: 'List installed browser extensions in a profile',
    usage: 'quirky extension list [--profile <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'profile']
  },
  {
    path: ['extension', 'reload'],
    summary: 'Reload an already installed extension in active browser sessions',
    usage: 'quirky extension reload --extension-id <id> [--profile <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'extension-id', 'profile']
  },
  {
    path: ['browser', 'identity', 'get'],
    summary: 'Show the browser identity configured on this Quirky host',
    usage: 'quirky browser identity get [--json]',
    aliases: [['browser', 'identity', 'show']],
    allowedFlags: [...GLOBAL_FLAGS]
  },
  {
    path: ['browser', 'identity', 'set'],
    summary: 'Choose the browser identity for every page on this Quirky host',
    usage: 'quirky browser identity set --mode <clean|native> [--reset] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'mode', 'reset'],
    booleanFlags: ['reset']
  },
  {
    path: ['open-url'],
    summary: 'Open a URL on the paired client that hosts this terminal',
    usage: 'quirky open-url --url <url> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'url', 'worktree'],
    notes: ['`quirky <http(s) url>` is shorthand, so headless terminals can use quirky as BROWSER.']
  },
  {
    path: ['snapshot'],
    summary: 'Capture an accessibility snapshot of the active browser tab',
    usage:
      'quirky snapshot [--interactive] [--compact] [--depth <n>] [--selector <css>] [--urls] [--delta | --full] [--worktree <selector>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'interactive',
      'compact',
      'depth',
      'selector',
      'urls',
      'delta',
      'full',
      'worktree'
    ],
    notes: [
      'Without flags the snapshot is the whole accessibility tree, including page text.',
      'Each page keeps one --delta baseline: a navigation, a large change or different flags return the whole tree again and replace it.'
    ]
  },
  {
    path: ['screenshot'],
    summary: 'Save a viewport screenshot of the active browser tab and print its path',
    usage:
      'quirky screenshot [--format <png|jpeg>] [--if-changed] [--annotate] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'format', 'if-changed', 'annotate', 'worktree'],
    notes: [
      "In Quirky's desktop browser the image is in CSS pixels, so its x/y match page coordinates for `quirky mouse`."
    ]
  },
  {
    path: ['click'],
    summary: 'Click a browser element by ref',
    usage:
      'quirky click (--element <ref> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree']
  },
  {
    path: ['fill'],
    summary: 'Clear and fill a browser input by ref',
    usage:
      'quirky fill (--element <ref> | --selector <css|xpath>) (--value <text> | --value-stdin) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'value', 'value-stdin', 'worktree'],
    notes: ['--value-stdin drops one trailing newline and rejects empty input.']
  },
  {
    path: ['type'],
    summary: 'Type text at the current browser focus',
    usage: 'quirky type --input <text> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'input', 'worktree']
  },
  {
    path: ['select'],
    summary: 'Select a dropdown option by ref',
    usage:
      'quirky select (--element <ref> | --selector <css|xpath>) --value <value> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'value', 'worktree']
  },
  {
    path: ['scroll'],
    summary: 'Scroll the browser viewport',
    usage:
      'quirky scroll --direction <up|down> [--amount <pixels>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'direction', 'amount', 'worktree']
  },
  {
    path: ['goto'],
    summary: 'Navigate the active browser tab to a URL',
    usage: 'quirky goto --url <url> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'url', 'worktree']
  },
  {
    path: ['back'],
    summary: 'Navigate back in browser history',
    usage: 'quirky back [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['reload'],
    summary: 'Reload the active browser tab',
    usage: 'quirky reload [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['eval'],
    summary: 'Evaluate JavaScript in the browser page context',
    usage: 'quirky eval --expression <js> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'expression', 'worktree']
  },
  {
    path: ['wait'],
    summary: 'Wait for element, text, URL, load state, JS condition, or timeout',
    usage:
      'quirky wait [--selector <sel>] [--timeout <ms>] [--text <text>] [--url <pattern>] [--load <state>] [--fn <js>] [--state <hidden|visible>] [--worktree <selector>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'selector',
      'timeout',
      'text',
      'url',
      'load',
      'fn',
      'state',
      'worktree'
    ],
    notes: [
      `With a condition, --timeout is how long to wait for it (default ${BROWSER_WAIT_DEFAULT_TIMEOUT_MS} ms). Without one, --timeout is a plain pause.`
    ]
  },
  {
    path: ['check'],
    summary: 'Check a checkbox/radio by ref',
    usage:
      'quirky check (--element <ref> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree']
  },
  {
    path: ['uncheck'],
    summary: 'Uncheck a checkbox/radio by ref',
    usage:
      'quirky uncheck (--element <ref> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree']
  },
  {
    path: ['focus'],
    summary: 'Focus a browser element by ref',
    usage:
      'quirky focus (--element <ref> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree']
  },
  {
    path: ['clear'],
    summary: 'Clear an input element by ref',
    usage:
      'quirky clear (--element <ref> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree']
  },
  {
    path: ['select-all'],
    summary: 'Select all text in an input by ref',
    usage:
      'quirky select-all (--element <ref> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree']
  },
  {
    path: ['keypress'],
    summary: 'Press a key (Enter, Tab, Escape, ArrowDown, etc.)',
    usage: 'quirky keypress --key <name> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'worktree']
  },
  {
    path: ['pdf'],
    summary: 'Export the active browser tab as PDF',
    usage: 'quirky pdf [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['full-screenshot'],
    summary: 'Save a full-page screenshot (beyond viewport) and print its path',
    usage: 'quirky full-screenshot [--format <png|jpeg>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'format', 'worktree']
  },
  {
    path: ['hover'],
    summary: 'Hover over a browser element by ref',
    usage:
      'quirky hover (--element <ref> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree']
  },
  {
    path: ['drag'],
    summary: 'Drag from one element to another',
    usage: 'quirky drag --from <ref> --to <ref> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'from', 'to', 'worktree']
  },
  {
    path: ['upload'],
    summary: 'Upload files to a file input, or to the one a picker button opens',
    usage:
      'quirky upload (--element <ref> | --selector <css|xpath>) --files <path,...> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'files', 'worktree']
  },
  {
    path: ['tab', 'list'],
    summary: 'List open browser tabs',
    usage:
      'quirky tab list [--type <all|terminal|editor|markdown|chat|browser>] [--worktree <selector|all>] [--show-profile] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'show-profile', 'type'],
    notes: [
      ...TAB_TYPE_NOTES,
      'Without --worktree, lists the current worktree, or every worktree when none resolves. Pass --worktree all to list every worktree.'
    ]
  },
  {
    path: ['tab', 'show'],
    summary: 'Show one browser tab by page id',
    usage:
      'quirky tab show --page <id> [--type <all|terminal|editor|markdown|chat|browser>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'page', 'worktree', 'type'],
    notes: TAB_TYPE_NOTES
  },
  {
    path: ['tab', 'annotations'],
    summary: "Show the notes the user left on a browser tab and hasn't sent yet",
    usage: 'quirky tab annotations [--page <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'page', 'worktree']
  },
  {
    path: ['tab', 'current'],
    summary: 'Show the current browser tab',
    usage:
      'quirky tab current [--type <all|terminal|editor|markdown|chat|browser>] [--worktree <selector|all>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'type'],
    notes: TAB_TYPE_NOTES
  },
  {
    path: ['tab', 'switch'],
    summary: 'Switch the active browser tab',
    usage:
      'quirky tab switch (--index <n> | --page <id>) [--type <all|terminal|editor|markdown|chat|browser>] [--worktree <selector>] [--focus] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'index', 'page', 'worktree', 'focus', 'type'],
    notes: TAB_TYPE_NOTES
  },
  {
    path: ['tab', 'create'],
    summary: 'Create a new browser tab in the current worktree',
    usage:
      'quirky tab create [--url <url>] [--type <browser>] [--worktree <selector>] [--profile <id>] [--split <right|left|down|up>] [--headless | --focus] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'url',
      'worktree',
      'profile',
      'split',
      'type',
      'headless',
      'focus'
    ],
    booleanFlags: ['headless'],
    notes: [
      ...TAB_TYPE_NOTES,
      'By default the tab opens in the background. --focus selects it without switching workspaces or raising a window.',
      'Use --headless to open a tab in a Quirky server’s own browser instead of on a paired desktop.'
    ]
  },
  {
    path: ['tab', 'profile', 'list'],
    summary: 'List browser session profiles available to browser tabs',
    usage: 'quirky tab profile list [--json]',
    allowedFlags: [...GLOBAL_FLAGS]
  },
  {
    path: ['tab', 'profile', 'create'],
    summary: 'Create a browser session profile for browser tabs',
    usage: 'quirky tab profile create --label <name> [--scope <isolated|imported>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'label', 'scope']
  },
  {
    path: ['tab', 'profile', 'delete'],
    destructive: true,
    summary: 'Delete a browser session profile used by browser tabs',
    usage: 'quirky tab profile delete --profile <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'profile']
  },
  {
    path: ['tab', 'profile', 'set'],
    summary: 'Switch a browser tab to a different browser profile',
    usage: 'quirky tab profile set (--page <id> | --worktree <selector>) --profile <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'profile', 'page', 'worktree']
  },
  {
    path: ['tab', 'profile', 'show'],
    summary: 'Show the browser profile bound to a tab',
    usage: 'quirky tab profile show --page <id> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'page', 'worktree']
  },
  {
    path: ['tab', 'profile', 'use-default'],
    summary: 'Switch a browser tab back to the default browser profile',
    usage: 'quirky tab profile use-default --page <id> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'page', 'worktree']
  },
  {
    path: ['tab', 'profile', 'clone'],
    summary: 'Clone a browser tab into a different browser profile',
    usage: 'quirky tab profile clone --profile <id> [--page <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'profile', 'page', 'worktree']
  },
  {
    path: ['tab', 'close'],
    destructive: true,
    summary: 'Close a browser tab',
    usage:
      'quirky tab close [--index <n>] [--page <id>] [--type <all|terminal|editor|markdown|chat|browser>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'index', 'page', 'worktree', 'type'],
    notes: TAB_TYPE_NOTES
  },
  {
    path: ['tab', 'focus'],
    summary: 'Make a tab the active tab of its group, whatever its type',
    usage:
      'quirky tab focus <id> [--type <all|terminal|editor|markdown|chat|browser>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'type', 'worktree'],
    positionalArgs: ['id'],
    notes: ['Get tab ids from `quirky tab list --type all`.']
  },
  {
    path: ['tab', 'move'],
    summary: 'Move a tab to another tab group',
    usage:
      'quirky tab move <id> --to-group <group-id> [--index <n>] [--type <all|terminal|editor|markdown|chat|browser>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'to-group', 'index', 'type', 'worktree'],
    positionalArgs: ['id'],
    notes: [
      'Group ids appear as groupId in `quirky tab list --type all --json`. --index places the tab at that position in the group.'
    ]
  },
  {
    path: ['tab', 'pin'],
    summary: 'Pin a tab',
    usage:
      'quirky tab pin <id> [--type <all|terminal|editor|markdown|chat|browser>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'type', 'worktree'],
    positionalArgs: ['id']
  },
  {
    path: ['tab', 'unpin'],
    summary: 'Unpin a pinned tab',
    usage:
      'quirky tab unpin <id> [--type <all|terminal|editor|markdown|chat|browser>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'type', 'worktree'],
    positionalArgs: ['id']
  },
  {
    path: ['exec'],
    summary: 'Run any agent-browser command against the active browser tab',
    usage: 'quirky exec --command "<agent-browser command>" [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'command', 'worktree']
  }
]

export const BROWSER_BASIC_COMMAND_SPECS = withBrowserExpectUrlFlag(
  withBrowserPageTarget(browserBasicSpecs)
)
