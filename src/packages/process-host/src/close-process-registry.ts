export async function closeProcessRegistry(input: {
  attempts: number
  hasEntries: () => boolean
  entryIds: () => Iterable<string>
  closeEntry: (id: string) => Promise<boolean>
  failureMessage: string
}): Promise<void> {
  const failures: unknown[] = []
  for (let attempt = 0; attempt < input.attempts && input.hasEntries(); attempt++) {
    const entries = Array.from(input.entryIds())
    await Promise.all(
      entries.map(async (id) => {
        try {
          await input.closeEntry(id)
        } catch (reason) {
          failures.push(reason)
        }
      })
    )
  }
  if (input.hasEntries()) {
    if (failures.length) {
      throw new AggregateError(failures, input.failureMessage)
    }
    throw new Error(input.failureMessage)
  }
}
