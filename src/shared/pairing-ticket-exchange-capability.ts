// Why dependency-free: protocol-version.ts reaches bundles that cannot resolve zod or crypto; the schema lives in pairing-ticket-exchange-contract.ts.

// Why: older hosts lack the method, so clients exchange only when this is advertised and otherwise keep the pairing token.
export const PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY = 'pairing.ticket-exchange.v1' as const

export const PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITIES = [
  PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY
] as const

export const EXCHANGE_PAIRING_TICKET_METHOD = 'pairing.exchangeTicket' as const
