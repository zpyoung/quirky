import { invoke } from '@quirky/plugin-sdk/panel'

// A panel message holds 64 KiB, and a character can take several bytes.
const UPLOAD_PART = 12_000

/** What every section needs to ask the worker something and to explain a refusal. */
export function panelRequests({ t, has, state, say }) {
  const call = (command, input) => invoke(command, { projectKey: state.projectKey, ...input })

  function complain({ problem, detail }) {
    const [kind, reason] = problem.split('.')
    const key = `problem.${kind}`
    const text = has(key) ? t(key, { reason }) : t('problem.other', { reason: problem })
    say(detail ? `${text} ${detail}` : text, true)
  }

  /** Returns null once it has explained why the file wasn't received. */
  async function upload(file) {
    const uploadId = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const text = await file.text()
    for (let index = 0; index * UPLOAD_PART < Math.max(1, text.length); index += 1) {
      const part = text.slice(index * UPLOAD_PART, (index + 1) * UPLOAD_PART) || ' '
      const result = await call('datasets.upload', { uploadId, index, text: part })
      if (result.problem) {
        complain(result)
        return null
      }
    }
    return uploadId
  }

  /** All parts of a long text, or null once it has explained why the worker refused. */
  async function readText(command, input) {
    let text = ''
    /** @type {number | null} */
    let offset = 0
    while (offset !== null) {
      const part = await call(command, { ...input, offset })
      if (part.problem) {
        complain(part)
        return null
      }
      text += part.text
      offset = part.nextOffset
    }
    return text
  }

  return { call, complain, upload, readText }
}
