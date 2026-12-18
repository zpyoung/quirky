export function waitFor(promise, signal) {
  return new Promise((resolve, reject) => {
    function abort() {
      reject(signal.reason)
    }
    if (signal.aborted) {
      abort()
    } else {
      signal.addEventListener('abort', abort, { once: true })
    }
    Promise.resolve(promise).then(
      (value) => {
        signal.removeEventListener('abort', abort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', abort)
        reject(error)
      }
    )
  })
}

export function createRevisionQueue(apply) {
  let latest
  let controller
  let task
  let pending = false
  let closed = false

  function reconcile(supersede = false) {
    if (closed || !latest) {
      return
    }
    pending = true
    if (supersede) {
      controller?.abort()
    }
    task ??= Promise.resolve().then(async () => {
      try {
        while (pending && !closed) {
          pending = false
          controller = new AbortController()
          await apply(latest, controller.signal)
        }
      } finally {
        controller = undefined
        task = undefined
      }
    })
  }

  return {
    offer(snapshot) {
      if (closed || (latest && snapshot.revision <= latest.revision)) {
        return false
      }
      latest = snapshot
      reconcile(true)
      return true
    },
    reconcile,
    async settled() {
      while (task) {
        await task
      }
    },
    close() {
      closed = true
      controller?.abort()
    }
  }
}
