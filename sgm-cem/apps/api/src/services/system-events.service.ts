export interface SystemErrorEvent {
  id: string
  occurredAt: string
  method: string
  path: string
  statusCode: number
  code: string
  message: string
}

const MAX_EVENTS = 50
const events: SystemErrorEvent[] = []

/** Garde une fenêtre mémoire bornée des erreurs serveur, sans corps ni données personnelles. */
export function recordSystemError(event: Omit<SystemErrorEvent, 'id' | 'occurredAt'>): void {
  events.unshift({ ...event, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, occurredAt: new Date().toISOString() })
  if (events.length > MAX_EVENTS) events.length = MAX_EVENTS
}

export function listSystemErrors(limit = 20): SystemErrorEvent[] {
  return events.slice(0, Math.min(MAX_EVENTS, Math.max(1, limit)))
}
