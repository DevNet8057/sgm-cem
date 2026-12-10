import { describe, expect, it, vi } from 'vitest'
import { matchLegacyNotificationId, resolveLegacyNotificationId, resolveNotificationRoute } from './notificationTarget'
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

  it('retrouve le dossier unique d’une ancienne notification membre', () => {
    const notice = notification({
      title: 'Paiement confirme',
      type: 'CONTRIBUTION',
      body: 'Votre contribution de 2 000 FCFA (COL-2026) a ete confirmee.',
    })
    const route = resolveNotificationRoute(notice, 'MEMBRE')!
    expect(matchLegacyNotificationId(notice, route, [
      { id: 'wrong', montant: 2000, rubrique: { code: 'AUTRE' } },
      { id: 'right', montant: 2000, rubrique: { code: 'COL-2026' } },
    ])).toBe('right')
  })

  it('ne choisit pas un dossier ambigu si plusieurs lignes correspondent', () => {
    const notice = notification({
      title: 'Paiement a confirmer', type: 'CONTRIBUTION',
      body: 'Paul Nkodo - 2 000 FCFA (COL-2026)',
    })
    const route = resolveNotificationRoute(notice, 'COLLECTEUR')!
    const candidates = [
      { id: 'one', montant: 2000, rubrique: { code: 'COL-2026' }, membre: { user: { fullName: 'Paul Nkodo' } } },
      { id: 'two', montant: 2000, rubrique: { code: 'COL-2026' }, membre: { user: { fullName: 'Paul Nkodo' } } },
    ]
    expect(matchLegacyNotificationId(notice, route, candidates)).toBeUndefined()
  })

  it('cherche les anciennes notifications dans l’historique correspondant au rôle', async () => {
    const notice = notification({
      title: 'Paiement confirme', type: 'CONTRIBUTION',
      body: 'Votre contribution de 100 FCFA (COL-2026) a ete confirmee.',
    })
    const route = resolveNotificationRoute(notice, 'MEMBRE')!
    const read = vi.fn().mockResolvedValue({ data: { data: [
      { id: 'member-row', montant: 100, rubrique: { code: 'COL-2026' } },
    ] } })
    await expect(resolveLegacyNotificationId(notice, route, read)).resolves.toBe('member-row')
    expect(read).toHaveBeenCalledWith('/contributions/me', { params: { limit: 100 } })
  })
})
