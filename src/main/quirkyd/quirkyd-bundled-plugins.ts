import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { z } from 'zod'

const archiveSchema = z.object({
  version: z.literal(1),
  files: z.array(z.object({ path: z.string().min(1), base64: z.string() }))
})

/** Writes the packaged plugin set out as the directory the bundled bootstrap installs from. */
export async function unpackQuirkydBundledPlugins(
  archivePath: string,
  root: string
): Promise<void> {
  const { files } = archiveSchema.parse(JSON.parse(await readFile(archivePath, 'utf8')))
  await rm(root, { recursive: true, force: true })
  for (const file of files) {
    if (isAbsolute(file.path) || file.path.split('/').includes('..')) {
      throw new Error(`bundled plugin archive path escapes its root: ${file.path}`)
    }
    const destination = join(root, ...file.path.split('/'))
    await mkdir(dirname(destination), { recursive: true })
    await writeFile(destination, Buffer.from(file.base64, 'base64'))
  }
}
