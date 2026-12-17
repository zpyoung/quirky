import { runProcess } from '@quirky/process-host'
import { windowsPowerShellPath } from '@quirky/process-host/windows-system-binary'
import { routeFontList } from './local-modules/worker-router'

let cachedFontNames: string[] | undefined
let fontNamesPromise: Promise<string[]> | undefined
const SYSTEM_FONT_LIST_TIMEOUT_MS = 15_000
// Why: large macOS font catalogs can make system_profiler exceed 15s even
// when it is healthy; keep the longer wait scoped to that slow command.
const MAC_SYSTEM_FONT_LIST_TIMEOUT_MS = 45_000

export async function listSystemFontFamilies(): Promise<string[]> {
  const fonts = await routeFontList(systemFontNames())
  return fonts.length > 0 ? fonts : fallbackFonts()
}

function systemFontNames(): string[] | Promise<string[]> {
  if (cachedFontNames) {
    return cachedFontNames
  }
  // Cache OS discovery, not an implementation's result.
  fontNamesPromise ??= loadSystemFontNames()
    .catch(() => [])
    .then((names) => {
      cachedFontNames = names
      fontNamesPromise = undefined
      return names
    })
  return fontNamesPromise
}

function loadSystemFontNames(): Promise<string[]> {
  if (process.platform === 'darwin') {
    return listMacFonts()
  }
  if (process.platform === 'win32') {
    return listWindowsFonts()
  }
  return listLinuxFonts()
}

function listMacFonts(): Promise<string[]> {
  return execFileText(
    'system_profiler',
    ['SPFontsDataType', '-json'],
    32 * 1024 * 1024,
    MAC_SYSTEM_FONT_LIST_TIMEOUT_MS
  ).then((output) => {
    const catalog: unknown = JSON.parse(output)
    const families: string[] = []
    if (
      !catalog ||
      typeof catalog !== 'object' ||
      !('SPFontsDataType' in catalog) ||
      !Array.isArray(catalog.SPFontsDataType)
    ) {
      return families
    }
    const fonts: unknown[] = catalog.SPFontsDataType
    for (const font of fonts) {
      if (
        !font ||
        typeof font !== 'object' ||
        !('typefaces' in font) ||
        !Array.isArray(font.typefaces)
      ) {
        continue
      }
      const typefaces: unknown[] = font.typefaces
      for (const face of typefaces) {
        if (
          face &&
          typeof face === 'object' &&
          'family' in face &&
          typeof face.family === 'string'
        ) {
          families.push(face.family)
        }
      }
    }
    return families
  })
}

function listLinuxFonts(): Promise<string[]> {
  return execFileText('fc-list', [':', 'family'], 8 * 1024 * 1024).then((output) =>
    output.split('\n').flatMap((line) => line.split(','))
  )
}

function listWindowsFonts(): Promise<string[]> {
  // Why: PowerShell 5.1 emits redirected stdout in the OEM code page; pin UTF-8
  // before the first name is written or localized families arrive as mojibake (#12590).
  const script = `
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing
$fonts = New-Object System.Drawing.Text.InstalledFontCollection
$fonts.Families | ForEach-Object { $_.Name }
`

  return execFileText(
    windowsPowerShellPath(),
    // Why: policy gates script *files*, not -Command, so the switch was a Defender-weighted no-op.
    ['-NoProfile', '-NonInteractive', '-Command', script],
    8 * 1024 * 1024
  ).then((output) => output.split('\n'))
}

async function execFileText(
  command: string,
  args: string[],
  maxBuffer: number,
  timeoutMs = SYSTEM_FONT_LIST_TIMEOUT_MS
): Promise<string> {
  // Why: font discovery is a startup convenience; a stuck OS font tool should
  // fall back rather than keep settings IPC pending forever.
  const result = await runProcess({
    program: command,
    args,
    timeoutMs,
    maxOutputBytes: maxBuffer
  })
  if (result.timedOut) {
    throw new Error(`Timed out listing system fonts with ${command}`)
  }
  if (result.code !== 0) {
    throw new Error(`Failed to list system fonts with ${command}`)
  }
  return result.stdout
}

function fallbackFonts(): string[] {
  if (process.platform === 'darwin') {
    return ['SF Mono', 'Menlo', 'Monaco', 'JetBrains Mono', 'Fira Code']
  }
  if (process.platform === 'win32') {
    return ['Cascadia Mono', 'Consolas', 'Lucida Console', 'JetBrains Mono', 'Fira Code']
  }
  return [
    'JetBrains Mono',
    'Fira Code',
    'DejaVu Sans Mono',
    'Liberation Mono',
    'Ubuntu Mono',
    'Noto Sans Mono'
  ]
}
