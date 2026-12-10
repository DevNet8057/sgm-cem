import type { Notification, UserRole } from '@/types'

export const NOTIFICATION_VIEWS = [
  'contributions',
  'mes-contributions',
  'validations',
  'litiges',
  'transfer-validations',
  'collecteurs',
  'collectes-publiques',
  'rubriques',
  'observabilite',
] as const

export type NotificationView = typeof NOTIFICATION_VIEWS[number]

export interface NotificationRoute {
  view: NotificationView
  id?: string
  legacyFallback: boolean
}

const VIEW_SET = new Set<string>(NOTIFICATION_VIEWS)

function safeView(value: unknown): NotificationView | undefined {
  return typeof value === 'string' && VIEW_SET.has(value)
    ? value as NotificationView
    : undefined
}

function safeId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
    ? value
    : undefined
}

function normalize(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}

/**
 * Current notifications carry an explicit view and record id. Older rows in
 * production predate those fields, so route recognizable messages to their
 * work queue and clearly indicate when no exact record id was saved.
 */
export function resolveNotificationRoute(
  notification: Notification,
  role?: UserRole,
): NotificationRoute | undefined {
  const data = notification.data
  const id = safeId(notification.targetId)
    ?? safeId(data?.targetId)
    ?? safeId(data?.contributionId)
    ?? safeId(data?.transferId)
    ?? safeId(data?.collecteId)
  const explicitView = safeView(notification.targetView) ?? safeView(data?.targetView)
  if (explicitView) return { view: explicitView, id, legacyFallback: false }

  const title = normalize(notification.title)
  const body = normalize(notification.body)
  const text = `${title} ${body}`
  const isMember = role === 'MEMBRE'

  if (/paiement\s+a\s+confirmer|paiement.*attente.*confirmation/.test(text)) {
    return { view: isMember ? 'mes-contributions' : 'validations', id, legacyFallback: true }
  }
  if (/mobile money.*bloqu|transaction.*processing/.test(text)) {
    return { view: isMember ? 'mes-contributions' : 'contributions', id, legacyFallback: true }
  }
  if (/litige|contestation/.test(text) || notification.type === 'LITIGE') {
    return { view: isMember ? 'mes-contributions' : 'litiges', id, legacyFallback: true }
  }
  if (/transfert|fonds a receptionner|remis au tresorier/.test(text)) {
    return { view: role === 'COLLECTEUR' ? 'collecteurs' : 'transfer-validations', id, legacyFallback: true }
  }
  if (/collecte publique/.test(text)) {
    const canManage = role === 'ADMIN' || role === 'DEVELOPER' || role === 'TRESORIER'
    return { view: canManage ? 'collectes-publiques' : 'rubriques', id, legacyFallback: true }
  }
  if (notification.type === 'VALIDATION') {
    return { view: isMember ? 'mes-contributions' : 'validations', id, legacyFallback: true }
  }
  if (notification.type === 'CONTRIBUTION') {
    return { view: isMember ? 'mes-contributions' : 'contributions', id, legacyFallback: true }
  }
  if (notification.type === 'SYSTEM' || notification.type === 'ALERTE') {
    if (isMember) return { view: 'mes-contributions', id, legacyFallback: true }
    if (role === 'ADMIN' || role === 'DEVELOPER') {
      return { view: 'observabilite', id, legacyFallback: true }
    }
    return { view: 'contributions', id, legacyFallback: true }
  }

  return undefined
}
