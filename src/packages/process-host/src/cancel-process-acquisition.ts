type Connection = { close: () => Promise<boolean> }

export async function cancelProcessAcquisition(input: {
  cancel: () => void
  connection: () => Connection | null
  exitProven: () => boolean
  finished: Promise<void>
}): Promise<boolean> {
  input.cancel()
  const closing = input.connection()
  if (closing && true !== (await closing.close())) {
    return false
  }

  await input.finished
  if (input.exitProven()) {
    return true
  }
  const acquired = input.connection()
  return !acquired || acquired === closing || true === (await acquired.close())
}
