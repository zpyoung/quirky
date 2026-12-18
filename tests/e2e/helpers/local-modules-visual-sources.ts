import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const THEME_MODULE_ID = 'src/renderer/src/components/settings/AppearanceInterfaceSection.tsx'

const THEME_LABEL = "translate('auto.components.settings.AppearancePane.932ff1fbff', 'Theme')"

export async function createVisualThemeSource(directory: string, initialLabel: string) {
  const installedSource = await readFile(THEME_MODULE_ID, 'utf8')
  const anchor = installedSource.indexOf(THEME_LABEL)
  if (anchor === -1 || anchor !== installedSource.lastIndexOf(THEME_LABEL)) {
    throw new Error(`Expected one theme label in ${THEME_MODULE_ID}`)
  }

  await mkdir(dirname(join(directory, THEME_MODULE_ID)), { recursive: true })
  const root = await realpath(directory)
  const destination = join(root, THEME_MODULE_ID)
  const staged = `${destination}.tmp`

  async function save(label: string): Promise<void> {
    await writeFile(staged, installedSource.replace(THEME_LABEL, JSON.stringify(label)))
    await rename(staged, destination)
  }

  await save(initialLabel)
  return { root, save }
}
