// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Validations } from './Validations'

const { get, patch } = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
}))

vi.mock('@/lib/api', () => ({ default: { get, patch } }))
vi.mock('@/hooks/useFocusHighlight', () => ({ useFocusHighlight: () => null }))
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

describe('Validations — confirmation Mobile Money', () => {
  beforeEach(() => {
    get.mockReset()
    patch.mockReset()
    patch.mockResolvedValue({ data: { success: true, data: { receiptUrl: null } } })
  })

  afterEach(() => cleanup())

  it('ne propose Confirmer que pour une ligne autorisée par l’API', async () => {
    renderValidations([
      contribution('cash-1', 'ESPECES', { canConfirm: true, canDispute: false }),
      contribution('orange-1', 'ORANGE_MONEY', { canConfirm: false, canDispute: false }),
    ])

    expect(await screen.findByText('Membre cash-1')).not.toBeNull()
    expect(screen.getAllByRole('button', { name: /^Confirmer$/ })).toHaveLength(1)
    expect(screen.getByText('En attente du prestataire')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /^Confirmer$/ }))
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1))
    expect(patch).toHaveBeenCalledWith('/contributions/cash-1/confirm')
    expect(patch).not.toHaveBeenCalledWith('/contributions/orange-1/confirm')
  })

  it('masque Confirmer quand les permissions serveur sont absentes', async () => {
    renderValidations([contribution('legacy-cash', 'ESPECES')])

    expect(await screen.findByText('Membre legacy-cash')).not.toBeNull()
    expect(screen.queryByRole('button', { name: /^Confirmer$/ })).toBeNull()
    expect(screen.getByText('Confirmation non autorisée')).not.toBeNull()
  })
})
