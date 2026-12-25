/**
 * Says why something was decided. Texts with a count show `subject`. Elsewhere it is an ID, which
 * the caller names itself. A code from a newer worker is shown as it is, never left out.
 */
export function decisionReasons({ t, has }) {
  return {
    reasonText({ code, subject }) {
      const key = `reason.${code}`
      return has(key) ? t(key, { subject: subject ?? '–' }) : t('reason.unknown', { code })
    }
  }
}
