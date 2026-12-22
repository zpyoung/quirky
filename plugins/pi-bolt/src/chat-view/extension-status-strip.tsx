import { useAgentData } from '@quirky/plugin-sdk/chat-view'

const PREFIX = 'status:'
// Extensions color a status for a terminal, and those codes would show here as text.
const TERMINAL_COLORS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g')

/** What Pi's extensions report about themselves, as "name: value"; nothing when none do. */
export function ExtensionStatusStrip() {
  const statuses = useAgentData(PREFIX).map(({ key, value }) => {
    const name = key.slice(PREFIX.length)
    return { name, line: `${name}: ${String(value).replace(TERMINAL_COLORS, '')}` }
  })
  return (
    <>
      {/* Only the names are live, so a changing value isn't read out each time. */}
      <p className="pi-bolt-view-announcer" aria-live="polite">
        {statuses.length > 0
          ? `Extension status from ${statuses.map((status) => status.name).join(', ')}`
          : ''}
      </p>
      {statuses.length > 0 ? (
        <section className="pi-bolt-view-statuses" aria-label="Extensions">
          <strong aria-hidden="true">Extensions</strong>
          <ul>
            {statuses.map((status) => (
              <li key={status.name} title={status.line}>
                {status.line}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  )
}
