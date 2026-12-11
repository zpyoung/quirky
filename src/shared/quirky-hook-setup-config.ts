import type { QuirkyHooks } from './quirky-yaml-hook-types'

/** SHA-256 of empty setup content; shared commands added later must still be reviewed. */
export const NO_SHARED_SETUP_APPROVAL_HASH =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' as const

/** The setup and default-tab commands a setup trust approval covers. */
export function getSetupTrustContent(yamlHooks: QuirkyHooks | null): string {
  const defaultTabCommands = (yamlHooks?.defaultTabs ?? [])
    .map((tab, index) => {
      const command = tab.command?.trim()
      if (!command) {
        return null
      }
      const label = tab.title ? ` ${tab.title}` : ''
      return `# defaultTabs[${index + 1}]${label}\n${command}`
    })
    .filter((entry): entry is string => entry !== null)
  return [yamlHooks?.scripts?.setup?.trim(), ...defaultTabCommands].filter(Boolean).join('\n\n')
}
