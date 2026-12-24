/** Bounds a host request without leaving its caller waiting past the job's sync budget. */
export async function withinScopeSyncDeadline<T>(
  deadline: number,
  request: () => Promise<T>
): Promise<T> {
  const remaining = deadline - Date.now()
  if (remaining <= 0) {
    throw new Error('pipeline_sync_deadline')
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      request(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('pipeline_sync_deadline')), remaining)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}
