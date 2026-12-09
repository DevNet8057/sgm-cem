// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/appStore'
import { Validations } from './Validations'

const { get, patch } = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
}))

vi.mock('@/lib/api', () => ({ default: { get, patch } }))
vi.mock('@/components/contributions/ReceiptSuccessModal', () => ({ ReceiptSuccessModal: () => null }))

function contribution(
  id: string,
  modePaiement: string,
  actions?: { canConfirm?: boolean; canDispute?: boolean },
) {
  return {
    id,
    membreId: `member-${id}`,
    rubriqueId: `rubrique-${id}`,
    collecteurId: 'collector-test',
    montant: 100,
    modePaiement,
    statut: 'EN_ATTENTE_CONFIRMATION',
    paymentStatus: modePaiement === 'ESPECES' ? 'PENDING' : 'PROCESSING',
    createdAt: '2026-12-03T10:00:00.000Z',
    ...(actions ? { actions } : {}),
    membre: { user: { fullName: `Membre ${id}` } },
    rubrique: { title: `Rubrique ${id}`, code: `COL-${id}` },
    collecteur: { fullName: 'Collecteur test' },
  }
}

function renderValidations(data: unknown[]) {
  get.mockResolvedValue({ data: { success: true, data } })
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })

  return render(
    <QueryClientProvider client={queryClient}>
      <Validations />
    </QueryClientProvider>,
  )
}

function requireElement<T extends Element>(container: HTMLElement, selector: string): T {
  const element = container.querySelector<T>(selector)
  if (!element) throw new Error(`Élément de test introuvable : ${selector}`)
  return element
}

describe('Validations — confirmation Mobile Money', () => {
  beforeEach(() => {
    get.mockReset()
    patch.mockReset()
    patch.mockResolvedValue({ data: { success: true, data: { receiptUrl: null } } })
  })

  afterEach(() => { cleanup(); useAppStore.getState().setActiveView('dashboard') })

  it('charge la contribution de la notification par son identifiant exact', async () => {
    useAppStore.getState().navigateToNotification({ targetView: 'validations', targetId: 'cash-ancien' })
    const view = renderValidations([contribution('cash-ancien', 'ESPECES', { canConfirm: true })])
    await waitFor(() => expect(get).toHaveBeenCalledWith('/contributions/validations', { params: { id: 'cash-ancien' } }))
    await waitFor(() => expect(view.container.querySelector('article[data-focus-id="cash-ancien"]')).not.toBeNull())
    const row = requireElement<HTMLElement>(view.container, 'article[data-focus-id="cash-ancien"]')
    expect(within(row).getByRole('button', { name: /^Confirmer$/ })).not.toBeNull()
    expect(patch).not.toHaveBeenCalled()
  })

  it('ne propose Confirmer que pour une ligne autorisée par l’API', async () => {
    const view = renderValidations([
      contribution('cash-1', 'ESPECES', { canConfirm: true, canDispute: false }),
      contribution('orange-1', 'ORANGE_MONEY', { canConfirm: false, canDispute: false }),
    ])

    await waitFor(() => expect(view.container.querySelector('article[data-focus-id="cash-1"]')).not.toBeNull())
    const mobileCash = requireElement<HTMLElement>(view.container, 'article[data-focus-id="cash-1"]')
    const desktopCash = requireElement<HTMLElement>(view.container, 'tr[data-focus-id="cash-1"]')
    const mobileOrange = requireElement<HTMLElement>(view.container, 'article[data-focus-id="orange-1"]')
    const desktopOrange = requireElement<HTMLElement>(view.container, 'tr[data-focus-id="orange-1"]')

    expect(within(mobileCash).getByText('Membre cash-1')).not.toBeNull()
    expect(within(desktopCash).getByText('Membre cash-1')).not.toBeNull()
    expect(within(mobileCash).getByRole('button', { name: /^Confirmer$/ })).not.toBeNull()
    expect(within(desktopCash).getByRole('button', { name: /^Confirmer$/ })).not.toBeNull()
    expect(within(mobileOrange).queryByRole('button', { name: /^Confirmer$/ })).toBeNull()
    expect(within(desktopOrange).queryByRole('button', { name: /^Confirmer$/ })).toBeNull()
    expect(within(mobileOrange).getByText('En attente du prestataire')).not.toBeNull()
    expect(within(desktopOrange).getByText('En attente du prestataire')).not.toBeNull()

    fireEvent.click(within(mobileCash).getByRole('button', { name: /^Confirmer$/ }))
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1))
    expect(patch).toHaveBeenCalledWith('/contributions/cash-1/confirm')
    expect(patch).not.toHaveBeenCalledWith('/contributions/orange-1/confirm')
  })

  it('masque Confirmer quand les permissions serveur sont absentes', async () => {
    const view = renderValidations([contribution('legacy-cash', 'ESPECES')])

    await waitFor(() => expect(view.container.querySelector('article[data-focus-id="legacy-cash"]')).not.toBeNull())
    const mobileCard = requireElement<HTMLElement>(view.container, 'article[data-focus-id="legacy-cash"]')
    const desktopRow = requireElement<HTMLElement>(view.container, 'tr[data-focus-id="legacy-cash"]')

    expect(within(mobileCard).getByText('Membre legacy-cash')).not.toBeNull()
    expect(within(desktopRow).getByText('Membre legacy-cash')).not.toBeNull()
    expect(within(mobileCard).queryByRole('button', { name: /^Confirmer$/ })).toBeNull()
    expect(within(desktopRow).queryByRole('button', { name: /^Confirmer$/ })).toBeNull()
    expect(within(mobileCard).getByText('Confirmation non autorisée')).not.toBeNull()
    expect(within(desktopRow).getByText('Confirmation non autorisée')).not.toBeNull()
  })
})
