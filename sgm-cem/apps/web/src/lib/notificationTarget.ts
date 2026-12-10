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

export interface LegacyNotificationRecord {
  id: string
  montant?: number
  createdAt?: string
  updatedAt?: string
  confirmedAt?: string | null
  rubrique?: { code?: string }
  membre?: { user?: { fullName?: string } }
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
 * Old notifications did not store a record id. Match their visible reference
 * against the already role-scoped work queue/history, and only return an id
 * when the match is unique (or an unambiguous, very close timestamp match).
 */
export function matchLegacyNotificationId(
  notification: Notification,
  route: NotificationRoute,
  records: LegacyNotificationRecord[],
): string | undefined {
  if (route.id || !route.legacyFallback) return route.id

  const body = normalize(notification.body)
  const amountText = body.match(/([\d\s.,]+)\s*fcfa/i)?.[1]
  const code = body.match(/\(([^)]+)\)/)?.[1]
  if (!amountText || !code) return undefined
  const amount = Number(amountText.replace(/[^\d]/g, ''))
  if (!Number.isSafeInteger(amount) || amount <= 0) return undefined

  const memberName = /^votre contribution\b/i.test(body)
    ? undefined
    : notification.body.split(/\s[-–—]\s/, 1)[0]?.trim()
  const candidates = records.filter(record =>
    record.id &&
    record.montant === amount &&
    normalize(record.rubrique?.code ?? '') === normalize(code) &&
    (!memberName || normalize(record.membre?.user?.fullName ?? '') === normalize(memberName))
  )
  if (candidates.length === 1) return candidates[0].id
  if (candidates.length < 2) return undefined

  const noticeTime = Date.parse(notification.createdAt)
  if (!Number.isFinite(noticeTime)) return undefined
  const dated = candidates
    .map(record => ({
      id: record.id,
      distance: Math.abs(noticeTime - Date.parse(
        record.confirmedAt ?? record.updatedAt ?? record.createdAt ?? '',
      )),
    }))
    .filter(candidate => Number.isFinite(candidate.distance))
    .sort((a, b) => a.distance - b.distance)
  if (dated.length === 0 || dated[0].distance > 24 * 60 * 60 * 1000) return undefined
  if (dated[1] && dated[1].distance - dated[0].distance < 5 * 60 * 1000) return undefined
  return dated[0].id
}

type ApiRead = (
  path: string,
  config?: { params?: { limit: number } },
) => Promise<{ data?: { data?: unknown } }>

export async function resolveLegacyNotificationId(
  notification: Notification,
  route: NotificationRoute,
  read: ApiRead,
): Promise<string | undefined> {
  if (route.id || !route.legacyFallback) return route.id

  const endpoint = route.view === 'mes-contributions'
    ? '/contributions/me'
    : route.view === 'validations'
      ? '/contributions/validations'
      : route.view === 'litiges'
        ? '/contributions/litiges'
        : undefined
  if (!endpoint) return undefined

  const response = await read(endpoint, { params: { limit: 100 } })
  const data = response.data?.data
  if (!Array.isArray(data)) return undefined
  return matchLegacyNotificationId(notification, route, data as LegacyNotificationRecord[])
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
