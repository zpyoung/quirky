import { readFile, rename, writeFile } from 'node:fs/promises'

export const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'))

/** Replaces the file in one step, so that a crash cannot leave half of it. */
export async function saveJson(file, value) {
  await writeFile(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`)
  await rename(`${file}.tmp`, file)
}
