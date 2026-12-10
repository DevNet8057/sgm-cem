import { describe, expect, it } from 'vitest'
import { resolveNotificationRoute } from './notificationTarget'
import type { Notification } from '@/types'

function notification(overrides: Partial<Notification>): Notification {
  return {
    id: 'notification-test',
    title: 'Notification',
    body: '',
    type: 'INFO',
    isRead: true,
    createdAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  }
}

describe('resolveNotificationRoute', () => {
  it('uses the exact stored destination and contribution id', () => {
    expect(resolveNotificationRoute(notification({
      title: 'Paiement a confirmer',
      targetView: 'validations',
      targetId: 'contribution-42',
    }), 'COLLECTEUR')).toEqual({
      view: 'validations',
      id: 'contribution-42',
      legacyFallback: false,
    })
  })

  it('routes legacy confirmation notices to the validation queue', () => {
    expect(resolveNotificationRoute(notification({
      title: 'Paiement a confirmer',
      type: 'CONTRIBUTION',
      body: 'Paul - 2 000 FCFA (COL-2026)',
    }), 'COLLECTEUR')).toEqual({ view: 'validations', legacyFallback: true })
  })

  it('routes old blocked mobile-money alerts to contributions', () => {
    expect(resolveNotificationRoute(notification({
      title: 'Paiements Mobile Money bloqués',
      type: 'SYSTEM',
    }), 'DEVELOPER')).toEqual({ view: 'contributions', legacyFallback: true })
  })

  it('uses data ids when a legacy row has no first-class target columns', () => {
    expect(resolveNotificationRoute(notification({
      title: 'Paiement a confirmer',
      data: { contributionId: 'contribution-from-data' },
    }), 'TRESORIER')).toEqual({
      view: 'validations',
      id: 'contribution-from-data',
      legacyFallback: true,
    })
  })

  it('keeps unrelated messages without a guessed destination', () => {
    expect(resolveNotificationRoute(notification({ title: 'Assemblée générale', type: 'INFO' }), 'DEVELOPER')).toBeUndefined()
  })
})
