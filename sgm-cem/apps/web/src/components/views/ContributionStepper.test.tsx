// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Membre, Rubrique } from '@/types'
import { ContributionStepper } from './ContributionStepper'

const { get, post } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}))

vi.mock('@/lib/api', () => ({ default: { get, post } }))

vi.mock('@/components/ui/SearchableSelect', () => ({
  SearchableSelect: ({
    label,
    value,
    onChange,
    options,
  }: {
    label: string
    value: string
    onChange: (value: string) => void
    options: Array<{ value: string; label: string }>
  }) => (
    <label>
      {label}
      <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
        <option value="">Sélectionner</option>
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>
  ),
}))

vi.mock('@/components/payments/AllocationEditor', () => ({
  AllocationEditor: () => null,
}))

vi.mock('@/components/contributions/ReceiptSuccessModal', () => ({
  ReceiptSuccessContent: () => <div>Reçu simulé</div>,
}))

const paymentConfig = {
  yeliiCommissionRate: 0.025,
  mobileMoneyEnabled: true,
  cashEnabled: true,
  cardEnabled: false,
}

const membres: Membre[] = [{
  id: 'membre-1',
  userId: 'user-1',
  memberId: 'CEM-001',
  categorie: 'MCE_EN_SERVICE',
  groupe: 'TEMPLE',
  statut: 'EN_SUIVI',
  profilFinancier: 'TRAVAILLEUR',
  dateAdhesion: '2025-01-01',
  isActive: true,
  user: { fullName: 'Benilde Njeutchou', email: 'benilde@example.test', role: 'MEMBRE' },
}]

const rubriques: Rubrique[] = [{
  id: 'rubrique-1',
  code: 'COL-TEST',
  title: 'Contribution test',
  type: 'PONCTUELLE',
  priority: 'NORMAL',
  status: 'OUVERTE',
  fiscalYear: 2026,
  openDate: '2026-01-01',
  amountTravailleur: 100,
  targetAll: true,
  createdAt: '2026-01-01T00:00:00.000Z',
}]

function renderStepper(options: {
  configFailsFirstAttempt?: boolean
  failPreflight?: boolean
  preflightConfig?: typeof paymentConfig
} = {}, onSuccess: () => void = () => {}) {
  let configCalls = 0
  get.mockImplementation(async (url: string) => {
    if (url !== '/payments/config') return { data: { data: {} } }
    configCalls += 1
    if (options.configFailsFirstAttempt && configCalls === 1) throw new Error('Configuration indisponible')
    if (options.failPreflight && configCalls === 2) throw new Error('Configuration temporairement indisponible')
    const responseConfig = options.preflightConfig && configCalls >= 2 ? options.preflightConfig : paymentConfig
    return { data: { success: true, data: responseConfig } }
  })
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })

  return render(
    <QueryClientProvider client={queryClient}>
      <ContributionStepper membres={membres} rubriques={rubriques} onClose={() => {}} onSuccess={onSuccess} />
    </QueryClientProvider>
  )
}

async function selectPaymentDetails() {
  fireEvent.change(screen.getByLabelText('Membre'), { target: { value: 'membre-1' } })
  fireEvent.change(screen.getByLabelText('Rubrique'), { target: { value: 'rubrique-1' } })
  fireEvent.click(screen.getByRole('button', { name: /Suivant/ }))
  await screen.findByText('Choisissez le mode de règlement :')
}

async function enabledButton(label: RegExp) {
  const button = await screen.findByRole('button', { name: label })
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false))
  return button
}

async function flushMicrotasks() {
  for (let index = 0; index < 12; index += 1) await Promise.resolve()
}

function pressed(label: RegExp) {
  return screen.getByRole('button', { name: label }).getAttribute('aria-pressed') === 'true'
}

describe('ContributionStepper — choix exclusif du mode', () => {
  beforeEach(() => {
    get.mockReset()
    post.mockReset()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it.each([
    ['MTN MoMo', /MTN MoMo/],
    ['Orange Money', /Orange Money/],
  ])('une sélection %s puis Espèces ne garde qu’une seule coche', async (_name, operator) => {
    renderStepper()
    await selectPaymentDetails()

    fireEvent.click(await enabledButton(operator))
    expect(pressed(operator)).toBe(true)
    fireEvent.click(await enabledButton(/Espèces/))

    expect(pressed(/Espèces/)).toBe(true)
    expect(pressed(/MTN MoMo/)).toBe(false)
    expect(pressed(/Orange Money/)).toBe(false)
  })
})

describe('ContributionStepper — récapitulatif et envoi', () => {
  beforeEach(() => {
    get.mockReset()
    post.mockReset()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('montre les frais sur 100 FCFA et envoie le montant de contribution au fournisseur', async () => {
    post.mockResolvedValue({
      data: { success: true, data: { contributionId: 'contribution-1', status: 'PROCESSING' } },
    })
    renderStepper()
    await selectPaymentDetails()
    fireEvent.click(await enabledButton(/MTN MoMo/))
    fireEvent.change(await screen.findByPlaceholderText('Numéro du payeur (6XXXXXXXX)'), { target: { value: '670000001' } })
    fireEvent.click(await enabledButton(/Suivant/))

    expect(screen.getAllByText('Montant de la contribution')[0].parentElement?.textContent).toMatch(/100/)
    expect(screen.getByText(/Frais de transaction/).parentElement?.textContent).toMatch(/3/)
    expect(screen.getByText('Total débité').parentElement?.textContent).toMatch(/103/)

    fireEvent.click(await enabledButton(/Confirmer & Enregistrer/))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post).toHaveBeenCalledWith('/payments/initiate', expect.objectContaining({
      membreId: 'membre-1',
      rubriqueId: 'rubrique-1',
      montant: 100,
      modePaiement: 'YELII',
      mobileMoneyPhone: '670000001',
      paymentChannel: 'MTN',
    }))
  })

  it('n’envoie pas de numéro ni de canal opérateur pour un paiement en espèces', async () => {
    post.mockResolvedValue({
      data: { success: true, data: { contributionId: 'contribution-cash', status: 'SUCCESS' } },
    })
    renderStepper()
    await selectPaymentDetails()
    fireEvent.click(await enabledButton(/Suivant/))
    fireEvent.click(await enabledButton(/Confirmer & Enregistrer/))

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    const payload = post.mock.calls[0][1]
    expect(payload).toEqual(expect.objectContaining({
      membreId: 'membre-1',
      rubriqueId: 'rubrique-1',
      montant: 100,
      modePaiement: 'ESPECES',
    }))
    expect(payload).not.toHaveProperty('mobileMoneyPhone')
    expect(payload).not.toHaveProperty('paymentChannel')
  })

  it('garde la carte désactivée quand la configuration serveur la désactive', async () => {
    renderStepper()
    await selectPaymentDetails()
    await enabledButton(/Espèces/)
    const card = await screen.findByRole('button', { name: /Carte/ })

    expect(card.getAttribute('aria-disabled')).toBe('true')
    expect(card.hasAttribute('disabled')).toBe(true)
    fireEvent.click(card)
    expect(pressed(/Espèces/)).toBe(true)
    expect(post).not.toHaveBeenCalled()
  })

  it('bloque les modes et la navigation si la configuration échoue, puis permet de réessayer', async () => {
    renderStepper({ configFailsFirstAttempt: true })
    await selectPaymentDetails()

    expect(await screen.findByText(/configuration des paiements est indisponible ou invalide/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Espèces/ }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: /MTN MoMo/ }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: /Suivant/ }).hasAttribute('disabled')).toBe(true)
    expect(post).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /Réessayer la vérification/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: /Suivant/ }).hasAttribute('disabled')).toBe(false))
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('ignore le double clic de confirmation pendant une requête en cours', async () => {
    let resolvePost: ((value: unknown) => void) | undefined
    post.mockImplementation(() => new Promise(resolve => { resolvePost = resolve }))
    renderStepper()
    await selectPaymentDetails()
    fireEvent.click(await enabledButton(/Suivant/))
    const confirm = await enabledButton(/Confirmer & Enregistrer/)
    fireEvent.click(confirm)
    fireEvent.click(confirm)

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    resolvePost?.({ data: { success: true, data: { contributionId: 'contribution-cash', status: 'SUCCESS' } } })
  })

  it('bloque l’envoi au premier clic si le taux a changé, puis demande une confirmation au nouveau prix', async () => {
    post.mockResolvedValue({
      data: { success: true, data: { contributionId: 'contribution-rate', status: 'PROCESSING' } },
    })
    renderStepper({ preflightConfig: { ...paymentConfig, yeliiCommissionRate: 0.05 } })
    await selectPaymentDetails()
    fireEvent.click(await enabledButton(/MTN MoMo/))
    fireEvent.change(await screen.findByPlaceholderText('Numéro du payeur (6XXXXXXXX)'), { target: { value: '670000001' } })
    fireEvent.click(await enabledButton(/Suivant/))

    expect(screen.getByText('Total débité').parentElement?.textContent).toMatch(/103/)
    const confirm = await enabledButton(/Confirmer & Enregistrer/)
    fireEvent.click(confirm)

    expect(await screen.findByText(/frais ou la configuration ont changé/i)).toBeTruthy()
    expect(screen.getByText('Total débité').parentElement?.textContent).toMatch(/106/)
    expect(post).not.toHaveBeenCalled()

    fireEvent.click(await enabledButton(/Confirmer & Enregistrer/))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(get).toHaveBeenCalledTimes(3)
  })

  it('ne lance aucun paiement si le rafraîchissement de configuration échoue', async () => {
    renderStepper({ failPreflight: true })
    await selectPaymentDetails()
    fireEvent.click(await enabledButton(/MTN MoMo/))
    fireEvent.change(await screen.findByPlaceholderText('Numéro du payeur (6XXXXXXXX)'), { target: { value: '670000001' } })
    fireEvent.click(await enabledButton(/Suivant/))
    fireEvent.click(await enabledButton(/Confirmer & Enregistrer/))

    expect(await screen.findByText(/Impossible de vérifier la configuration des paiements/)).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('termine le polling borné même si la requête de statut ne répond jamais', async () => {
    const onSuccess = vi.fn()
    post.mockResolvedValue({
      data: { success: true, data: { contributionId: 'contribution-pending', status: 'PROCESSING' } },
    })
    renderStepper({}, onSuccess)
    await selectPaymentDetails()
    fireEvent.click(await enabledButton(/MTN MoMo/))
    fireEvent.change(await screen.findByPlaceholderText('Numéro du payeur (6XXXXXXXX)'), { target: { value: '670000001' } })
    fireEvent.click(await enabledButton(/Suivant/))
    get.mockImplementation(url => url === '/payments/config'
      ? Promise.resolve({ data: { success: true, data: paymentConfig } })
      : new Promise(() => {}))
    vi.useFakeTimers()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Confirmer & Enregistrer/ }))
      await flushMicrotasks()
    })
    expect(screen.getByText('Demande envoyée')).toBeTruthy()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_000)
    })
    expect(screen.getByText('Confirmation toujours en attente')).toBeTruthy()
    const statusCalls = get.mock.calls.filter(([url]) => url === '/payments/status/contribution-pending').length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_000)
    })
    expect(get.mock.calls.filter(([url]) => url === '/payments/status/contribution-pending')).toHaveLength(statusCalls)
    expect(post).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /Fermer et revenir à l'historique/ }))
    expect(onSuccess).toHaveBeenCalledOnce()
  })

  it('traite paymentStatus FAILED comme terminal même si statut de contribution reste en attente', async () => {
    post.mockResolvedValue({
      data: { success: true, data: { contributionId: 'contribution-failed', status: 'PROCESSING' } },
    })
    renderStepper()
    await selectPaymentDetails()
    fireEvent.click(await enabledButton(/MTN MoMo/))
    fireEvent.change(await screen.findByPlaceholderText('Numéro du payeur (6XXXXXXXX)'), { target: { value: '670000001' } })
    fireEvent.click(await enabledButton(/Suivant/))
    get.mockImplementation(url => url === '/payments/config'
      ? Promise.resolve({ data: { success: true, data: paymentConfig } })
      : Promise.resolve({ data: { data: { statut: 'EN_ATTENTE_CONFIRMATION', paymentStatus: 'FAILED' } } }))
    vi.useFakeTimers()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Confirmer & Enregistrer/ }))
      await flushMicrotasks()
    })
    expect(screen.getByText('Demande envoyée')).toBeTruthy()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
    expect(screen.getByText('Paiement refusé ou annulé')).toBeTruthy()
    expect(get.mock.calls.filter(([url]) => url === '/payments/status/contribution-failed')).toHaveLength(1)
  })

  it('garde le litige prioritaire sur paymentStatus SUCCESS et masque le reçu', async () => {
    post.mockResolvedValue({
      data: { success: true, data: { contributionId: 'contribution-dispute', status: 'PROCESSING' } },
    })
    renderStepper()
    await selectPaymentDetails()
    fireEvent.click(await enabledButton(/MTN MoMo/))
    fireEvent.change(await screen.findByPlaceholderText('Numéro du payeur (6XXXXXXXX)'), { target: { value: '670000001' } })
    fireEvent.click(await enabledButton(/Suivant/))
    get.mockImplementation(url => url === '/payments/config'
      ? Promise.resolve({ data: { success: true, data: paymentConfig } })
      : Promise.resolve({ data: { data: { statut: 'LITIGE', paymentStatus: 'SUCCESS', receiptUrl: 'https://example.test/recu.pdf' } } }))
    vi.useFakeTimers()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Confirmer & Enregistrer/ }))
      await flushMicrotasks()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })

    expect(screen.getByText('Paiement en litige')).toBeTruthy()
    expect(screen.queryByText('Reçu simulé')).toBeNull()
  })

  it('confirme le fallback EN_ATTENTE_CONFIRMATION avec paymentStatus SUCCESS et affiche le reçu', async () => {
    post.mockResolvedValue({
      data: { success: true, data: { contributionId: 'contribution-confirmed', status: 'PROCESSING' } },
    })
    renderStepper()
    await selectPaymentDetails()
    fireEvent.click(await enabledButton(/MTN MoMo/))
    fireEvent.change(await screen.findByPlaceholderText('Numéro du payeur (6XXXXXXXX)'), { target: { value: '670000001' } })
    fireEvent.click(await enabledButton(/Suivant/))
    get.mockImplementation(url => url === '/payments/config'
      ? Promise.resolve({ data: { success: true, data: paymentConfig } })
      : Promise.resolve({ data: { data: { statut: 'EN_ATTENTE_CONFIRMATION', paymentStatus: 'SUCCESS', receiptUrl: 'https://example.test/recu.pdf' } } }))
    vi.useFakeTimers()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Confirmer & Enregistrer/ }))
      await flushMicrotasks()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })

    expect(screen.getByText('Reçu simulé')).toBeTruthy()
  })

  it('garde le statut ANNULE prioritaire sur paymentStatus SUCCESS sans reçu', async () => {
    post.mockResolvedValue({
      data: { success: true, data: { contributionId: 'contribution-cancelled', status: 'PROCESSING' } },
    })
    renderStepper()
    await selectPaymentDetails()
    fireEvent.click(await enabledButton(/MTN MoMo/))
    fireEvent.change(await screen.findByPlaceholderText('Numéro du payeur (6XXXXXXXX)'), { target: { value: '670000001' } })
    fireEvent.click(await enabledButton(/Suivant/))
    get.mockImplementation(url => url === '/payments/config'
      ? Promise.resolve({ data: { success: true, data: paymentConfig } })
      : Promise.resolve({ data: { data: { statut: 'ANNULE', paymentStatus: 'SUCCESS', receiptUrl: 'https://example.test/recu.pdf' } } }))
    vi.useFakeTimers()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Confirmer & Enregistrer/ }))
      await flushMicrotasks()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })

    expect(screen.getByText('Paiement refusé ou annulé')).toBeTruthy()
    expect(screen.queryByText('Reçu simulé')).toBeNull()
  })
})
