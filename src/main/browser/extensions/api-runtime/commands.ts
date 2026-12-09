type Shortcut = { key: string; control: boolean; meta: boolean; alt: boolean; shift: boolean }
export type ExtensionCommand = {
  name: string
  description: string
  shortcut: string
  binding: Shortcut | null
}

const keyNames: Readonly<Record<string, string | undefined>> = {
  Comma: ',',
  Period: '.',
  Space: ' ',
  Up: 'ArrowUp',
  Down: 'ArrowDown',
  Left: 'ArrowLeft',
  Right: 'ArrowRight',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Insert: 'Insert',
  Delete: 'Delete',
  MediaNextTrack: 'MediaTrackNext',
  MediaPrevTrack: 'MediaTrackPrevious',
  MediaPlayPause: 'MediaPlayPause',
  MediaStop: 'MediaStop'
}
const punctuation: Readonly<Record<string, readonly string[] | undefined>> = {
  Comma: ['<', '≤', '¯'],
  Period: ['>', '≥', '˘']
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseShortcut(raw: unknown): Shortcut | null {
  if (typeof raw !== 'string' || raw.length > 64) {
    return null
  }
  const parts = raw.split('+')
  const key = parts.pop()?.trim()
  if (!key || (!/^[A-Z0-9]$/.test(key) && !Object.hasOwn(keyNames, key))) {
    return null
  }
  const result = { key, control: false, meta: false, alt: false, shift: false }
  for (const part of parts) {
    switch (part.trim()) {
      case 'Ctrl':
      case 'Command':
        if (result.meta) {
          return null
        }
        result.meta = true
        break
      case 'MacCtrl':
        if (result.control) {
          return null
        }
        result.control = true
        break
      case 'Alt':
      case 'Option':
        if (result.alt) {
          return null
        }
        result.alt = true
        break
      case 'Shift':
        if (result.shift) {
          return null
        }
        result.shift = true
        break
      default:
        return null
    }
  }
  if ((result.control || result.meta) && result.alt) {
    return null
  }
  const modified = result.control || result.meta || result.alt || result.shift
  return key.startsWith('Media')
    ? modified
      ? null
      : result
    : result.control || result.meta || result.alt
      ? result
      : null
}

export function readExtensionCommands(raw: unknown, action: boolean): ExtensionCommand[] {
  if (!record(raw)) {
    return []
  }
  let assigned = 0
  return Object.entries(raw).flatMap(([name, value]) => {
    if (
      !name ||
      name.length > 128 ||
      !record(value) ||
      (name.startsWith('_') && !(action && name === '_execute_action'))
    ) {
      return []
    }
    const suggested = value.suggested_key
    const binding =
      value.global !== true && assigned < 4
        ? parseShortcut(record(suggested) ? (suggested.mac ?? suggested.default) : suggested)
        : null
    if (binding) {
      assigned++
    }
    return [
      {
        name,
        description:
          name !== '_execute_action' && typeof value.description === 'string'
            ? value.description
            : '',
        binding,
        shortcut: binding
          ? `${binding.control ? '⌃' : ''}${binding.alt ? '⌥' : ''}${binding.shift ? '⇧' : ''}${binding.meta ? '⌘' : ''}${binding.key}`
          : ''
      }
    ]
  })
}

export function matchesExtensionCommand(binding: Shortcut, input: Electron.Input): boolean {
  if (
    binding.control !== input.control ||
    binding.meta !== input.meta ||
    binding.alt !== input.alt ||
    binding.shift !== input.shift
  ) {
    return false
  }
  const { key } = binding
  if (/^[A-Z0-9]$/.test(key)) {
    return input.code === (/^\d$/.test(key) ? `Digit${key}` : `Key${key}`)
  }
  const modified = Object.hasOwn(punctuation, key) ? punctuation[key] : undefined
  return (
    input.key === keyNames[key] ||
    (modified !== undefined &&
      key === input.code &&
      input.key === modified[input.alt ? (input.shift ? 2 : 1) : input.shift ? 0 : -1])
  )
}
