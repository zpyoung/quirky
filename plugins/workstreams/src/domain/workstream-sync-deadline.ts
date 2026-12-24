/** Bounds optional background reads without letting late replies continue the caller. */
export async function withinSyncDeadline<T>(
  deadline: number | undefined,
  read: () => Promise<T>
): Promise<T> {
  if (deadline === undefined) {
    return read()
  }
  const remaining = deadline - Date.now()
  if (remaining <= 0) {
    throw new Error('workstream_sync_deadline')
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('workstream_sync_deadline')), remaining)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}
