type Settings = Record<string, unknown>
type Input = { imported: Settings; current: Settings; defaults: Settings }

const ACCOUNT_KEYS = ['claudeManagedAccounts', 'codexManagedAccounts']

// pre-graphite terminal defaults, which count as unset
const LEGACY_DEFAULTS: Settings = {
  terminalThemeDark: 'Ghostty Default Style Dark',
  terminalThemeLight: 'Builtin Tango Light',
  terminalDividerColorDark: '#3f3f46',
  terminalDividerColorLight: '#d4d4d8'
}

function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true
  }
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return false
  }
  if (Array.isArray(left) !== Array.isArray(right)) {
    return false
  }
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.hasOwn(right, key) && sameValue(Reflect.get(left, key), Reflect.get(right, key))
    )
  )
}

/** Standalone twin of the imported settings selection; a worker cannot import it. */
export function run(input: Input): { fill: Settings } {
  const fill: Settings = {}
  for (const [key, value] of Object.entries(input.imported)) {
    if (
      !ACCOUNT_KEYS.includes(key) &&
      !(Object.hasOwn(LEGACY_DEFAULTS, key) && LEGACY_DEFAULTS[key] === value) &&
      sameValue(input.current[key], input.defaults[key])
    ) {
      fill[key] = value
    }
  }
  return { fill }
}
