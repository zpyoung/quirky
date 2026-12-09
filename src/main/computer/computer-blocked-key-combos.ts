import { splitComputerUseKeySpec } from '../../shared/computer-use-key-spec'
import { RuntimeClientError } from './runtime-client-error'

// Design ported from vercel-labs/agent-desktop's per-platform blocked_combo lists (Apache-2.0).
type BlockedKeyCombo = {
  modifiers: readonly string[]
  keys: readonly string[]
  effect: string
}

type PlatformKeyRules = {
  modifierAliases: Readonly<Record<string, string>>
  keyAliases: Readonly<Record<string, string>>
  // Most specific first so the error names what the combo would actually do.
  blocked: readonly BlockedKeyCombo[]
}

const SHARED_KEY_ALIASES = { esc: 'escape' }

// Aliases mirror how each provider maps modifier names to physical keys.
const MACOS_RULES: PlatformKeyRules = {
  modifierAliases: {
    cmd: 'cmd',
    command: 'cmd',
    meta: 'cmd',
    super: 'cmd',
    win: 'cmd',
    cmdorctrl: 'cmd',
    commandorcontrol: 'cmd',
    ctrl: 'ctrl',
    control: 'ctrl',
    alt: 'alt',
    option: 'alt',
    shift: 'shift'
  },
  // The macOS provider sends both names as the same physical Delete key.
  keyAliases: { ...SHARED_KEY_ALIASES, delete: 'backspace' },
  blocked: [
    { modifiers: ['cmd', 'ctrl'], keys: ['q'], effect: 'lock the screen' },
    { modifiers: ['cmd', 'shift'], keys: ['q'], effect: 'log out of macOS' },
    { modifiers: ['cmd', 'alt'], keys: ['escape'], effect: 'open the Force Quit window' },
    { modifiers: ['cmd', 'shift'], keys: ['backspace'], effect: 'empty the Trash' },
    { modifiers: ['cmd'], keys: ['q'], effect: 'quit the app' }
  ]
}


// Why: strip control and format characters (linear pass) so invisible/non-ASCII padding cannot hide blocked combos.
const BLOCKED_COMBO_CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/gu

// Extra modifiers still match: Cmd+Alt+Shift+Q logs out just like Cmd+Shift+Q.
function findBlockedKeyCombo(key: string, platform: NodeJS.Platform): BlockedKeyCombo | null {
  if (platform !== 'darwin') {
    return null
  }
  const rules = MACOS_RULES
  const parts = splitComputerUseKeySpec(key) ?? key.split('+')
  const modifiers = new Set<string>()
  let keyName = ''
  for (const part of parts) {
    const normalized = part.replace(BLOCKED_COMBO_CONTROL_OR_FORMAT, '').trim().toLowerCase()
    const modifier = rules.modifierAliases[normalized.replace(/[\s_-]/g, '')]
    if (modifier) {
      modifiers.add(modifier)
    } else {
      const aliased = rules.keyAliases[normalized] ?? normalized
      keyName = aliased
    }
  }
  return (
    rules.blocked.find(
      (combo) =>
        combo.keys.includes(keyName) && combo.modifiers.every((modifier) => modifiers.has(modifier))
    ) ?? null
  )
}

export function assertComputerKeyComboAllowed(
  params: Record<string, unknown>,
  key: string,
  platform: NodeJS.Platform
): void {
  if (params.allowSystemShortcut === true) {
    return
  }
  const blocked = findBlockedKeyCombo(key, platform)
  if (blocked) {
    throw new RuntimeClientError(
      'system_shortcut_blocked',
      `'${key}' would ${blocked.effect}, so computer use refuses it unless the caller passes --allow-system-shortcut`
    )
  }
}
