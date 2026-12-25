/** Settles like `work`, or to `late` once the time is up. What `work` does after that is ignored. */
export async function answerInTime<T, Late>(
  work: Promise<T>,
  milliseconds: number,
  late: Late
): Promise<T | Late> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<Late>((resolve) => {
    timer = setTimeout(() => resolve(late), Math.max(0, milliseconds))
  })
  try {
    return await Promise.race([work, limit])
  } finally {
    clearTimeout(timer)
  }
}
