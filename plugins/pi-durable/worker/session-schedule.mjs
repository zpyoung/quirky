import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = 'schedule.json'
/** A timer stands still while the computer sleeps and can end a moment early, so time is read again. */
const LONGEST_TIMER_MS = 60_000

function readSchedule(directory) {
  try {
    return JSON.parse(readFileSync(join(directory, FILE), 'utf8'))
  } catch {
    return null
  }
}

/**
 * Whether this session needs a process and from when, in a file the host reads while no worker
 * runs. It is raised before a commit that adds work and lowered only once the library has none, so
 * a crash between the two can make it say too much and never too little.
 */
export function createSessionSchedule({ directory, wakeUp, hasLiveWork, publish, onFailure }) {
  let saved = JSON.stringify(readSchedule(directory))
  let timer
  let raises = 0
  let wake = null
  let isEnded = false

  const wakeAt = (at) => {
    const left = at - Date.now()
    if (left <= 0) {
      wakeUp()
    } else {
      timer = setTimeout(() => wakeAt(at), Math.min(left, LONGEST_TIMER_MS))
    }
  }

  const save = (schedule) => {
    const text = JSON.stringify(schedule)
    if (text === saved) {
      return
    }
    const temporary = join(directory, `${FILE}.${process.pid}`)
    writeFileSync(temporary, text)
    renameSync(temporary, join(directory, FILE))
    saved = text
    publish(schedule)
  }

  const settle = async () => {
    const read = wake
    if (!read || raises > 0 || isEnded) {
      return
    }
    const state = read.active ? 'active' : (await hasLiveWork()) ? 'waiting' : 'idle'
    if (read !== wake || raises > 0 || isEnded) {
      return
    }
    save({ state, ...(state === 'waiting' && read.at !== undefined ? { at: read.at } : {}) })
  }
  const settled = () => settle().catch((error) => !isEnded && onFailure(error))

  return {
    /** The library's `onWake`: it arms no timer of its own once somebody listens. */
    changed(next) {
      wake = next
      clearTimeout(timer)
      if (next.active) {
        // A sleep can come due between the library's look at its tasks and this call.
        wakeUp()
      }
      if (next.at !== undefined) {
        wakeAt(next.at)
      }
      void settled()
    },
    /** Runs a commit that may add work or wake what waits. */
    async around(work) {
      raises += 1
      try {
        save({ state: 'active' })
        return await work()
      } finally {
        raises -= 1
        void settled()
      }
    },
    end() {
      isEnded = true
      clearTimeout(timer)
    }
  }
}
