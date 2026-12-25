/** The host has no limit of its own. Two calls of this length still fit in one command. */
const ANSWER_MS = 10_000

/** Rejects when the host doesn't answer. The call may still take effect, so repeat it safely. */
export async function hostAnswer<T>(call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      call,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('The host did not answer in time')), ANSWER_MS)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}
