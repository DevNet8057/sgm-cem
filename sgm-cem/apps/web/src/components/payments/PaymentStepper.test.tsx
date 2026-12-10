// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Membre, Rubrique } from '@/types'
import { PaymentStepper } from './PaymentStepper'

const { get, post, declare } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), declare: vi.fn() }))
vi.mock('@/lib/api', () => ({ default: { get, post } }))
vi.mock('@/hooks/useDeclareCashContribution', () => ({
  useDeclareCashContribution: () => ({ mutate: declare, isPending: false }),
  extractDeclareErrorMessage: () => 'Déclaration impossible',
}))
vi.mock('antd', () => ({
  Modal: ({ children, title, footer }: { children: ReactNode; title: ReactNode; footer: ReactNode }) => <div>{title}{children}{footer}</div>,
  Button: ({ children, onClick, disabled, loading }: { children: ReactNode; onClick?: () => void; disabled?: boolean; loading?: boolean }) => <button disabled={disabled || loading} onClick={onClick}>{children}</button>,
  Form: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Input: Object.assign((props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />, { TextArea: (props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...props} /> }),
  Alert: ({ message, action }: { message: ReactNode; action?: ReactNode }) => <div role="alert">{message}{action}</div>,
  Result: ({ title }: { title: ReactNode }) => <div>{title}</div>,
  Progress: () => null,
  Steps: () => null,
}))
vi.mock('@/components/ui/SearchableSelect', () => ({
  SearchableSelect: ({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: Array<{ value: string; label: string }> }) => <label>{label}<select aria-label={label} value={value} onChange={event => onChange(event.target.value)}><option value="">Choisir</option>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>,
}))
vi.mock('./AllocationEditor', () => ({
  AllocationEditor: ({ onNext, onAllocationsChange }: { onNext: () => void; onAllocationsChange: (value: Array<{ rubriqueId: string; montant: number }>) => void }) => <div><button onClick={onNext}>Choisir le moyen de paiement</button><button onClick={() => onAllocationsChange([{ rubriqueId: 'r1', montant: 50 }, { rubriqueId: 'r2', montant: 50 }])}>Répartir en deux</button></div>,
}))
vi.mock('@/components/contributions/ReceiptSuccessModal', () => ({
  ReceiptSuccessContent: ({ contributionId, amount }: { contributionId: string; amount?: number }) => <div data-testid="receipt">Reçu {contributionId} montant {amount}</div>,
}))

const config = { yeliiCommissionRate: 0.025, mobileMoneyEnabled: true, cashEnabled: true, cardEnabled: false }
const membres = [{ id: 'm1', userId: 'u1', memberId: 'CEM-001', phone: '670000001', profilFinancier: 'TRAVAILLEUR', user: { fullName: 'Membre recette', email: 'recette@example.test', role: 'MEMBRE' } }] as Membre[]
const rubriques = [{ id: 'r1', code: 'TEST1', title: 'Première rubrique', status: 'OUVERTE', amountTravailleur: 100 }, { id: 'r2', code: 'TEST2', title: 'Deuxième rubrique', status: 'OUVERTE', amountTravailleur: 100 }] as Rubrique[]
let configCalls = 0
let currentConfig: unknown = config
let preflightConfig: unknown
let configError = false
let statusResult: (url: string) => Promise<unknown>
function setup(selfService = true) {
  get.mockImplementation((url: string) => {
    if (url === '/payments/config') {
      configCalls += 1
      return configError ? Promise.reject(new Error('Indisponible')) : Promise.resolve({ data: { success: true, data: configCalls > 1 && preflightConfig ? preflightConfig : currentConfig } })
    }
    if (url === '/collecteurs/eligible-for-declaration') return Promise.resolve({ data: { data: [{ id: 'c1', fullName: 'Collecteur recette' }] } })
    return statusResult(url)
  })
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } } })}><PaymentStepper membres={membres} rubriques={rubriques} onClose={() => {}} selfService={selfService} initialRubriqueId="r1" initialMontant={100} /></QueryClientProvider>)
}
async function clickEnabled(name: RegExp) {
  const button = await screen.findByRole('button', { name })
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false))
  fireEvent.click(button)
}
async function recap() {
  await clickEnabled(/Choisir le moyen de paiement/)
  await screen.findByText('Choisissez le mode de règlement :')
  await clickEnabled(/^Suivant$/)
  await screen.findByText('Récapitulatif')
}
async function flush() { for (let i = 0; i < 20; i += 1) await Promise.resolve() }

beforeEach(() => {
  get.mockReset(); post.mockReset(); declare.mockReset()
  configCalls = 0; currentConfig = config; preflightConfig = undefined; configError = false
  statusResult = async () => ({ data: { data: { statut: 'EN_ATTENTE_CONFIRMATION', paymentStatus: 'PROCESSING' } } })
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('PaymentStepper — cohérence du paiement guidé', () => {
  it('affiche 100 FCFA de contribution, 3 FCFA de frais et 103 FCFA à payer', async () => {
    setup(); await recap()
    expect(screen.getByText(/Frais de transaction/).parentElement?.textContent).toMatch(/3/)
    expect(screen.getByText('Total à payer').parentElement?.textContent).toMatch(/103/)
    expect(post).not.toHaveBeenCalled()
  })

  it('bloque une configuration invalide puis permet sa vérification', async () => {
    currentConfig = { ...config, yeliiCommissionRate: Number.NaN }
    setup()
    await clickEnabled(/Choisir le moyen de paiement/)
    await waitFor(() => expect(screen.getByRole('button', { name: /^Suivant$/ }).hasAttribute('disabled')).toBe(true))
    expect(post).not.toHaveBeenCalled()
    currentConfig = config
    await clickEnabled(/Réessayer.*vérification|Réessayer/)
    await waitFor(() => expect(screen.getByRole('button', { name: /^Suivant$/ }).hasAttribute('disabled')).toBe(false))
  })

  it('exige un second consentement lorsque les frais changent avant l’envoi', async () => {
    preflightConfig = { ...config, yeliiCommissionRate: 0.05 }
    post.mockResolvedValue({ data: { success: true, data: { batchId: 'b1', contributions: [{ id: 'p1' }], status: 'PROCESSING' } } })
    setup(); await recap(); await clickEnabled(/Payer maintenant/)
    await screen.findByText(/configuration ont changé|frais ont changé/)
    expect(post).not.toHaveBeenCalled()
    expect(screen.getByText('Total à payer').parentElement?.textContent).toMatch(/105|106/)
    await clickEnabled(/Payer maintenant/)
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
  })

  it('ne transmet rien si Mobile Money est désactivé pendant la revérification', async () => {
    preflightConfig = { ...config, mobileMoneyEnabled: false }
    setup(); await recap(); await clickEnabled(/Payer maintenant/)
    await waitFor(() => expect(configCalls).toBeGreaterThan(1))
    expect(post).not.toHaveBeenCalled()
  })

  it('ignore deux clics de paiement dans la même séquence', async () => {
    post.mockImplementation(() => new Promise(() => {}))
    setup(); await recap()
    const pay = screen.getByRole('button', { name: /Payer maintenant/ })
    fireEvent.click(pay); fireEvent.click(pay)
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
  })

  it('réutilise la clé du même lot après une erreur réseau', async () => {
    post.mockRejectedValue(new Error('Réseau interrompu'))
    setup(); await recap(); await clickEnabled(/Payer maintenant/)
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    await clickEnabled(/Payer maintenant/)
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    expect(post.mock.calls[0][1].idempotencyKey).toBeTruthy()
    expect(post.mock.calls[1][1].idempotencyKey).toBe(post.mock.calls[0][1].idempotencyKey)
  })

  it('ne devine aucun identifiant lors d’un conflit de lot sans identifiant', async () => {
    post.mockRejectedValue({ response: { status: 409, data: { success: false, error: { code: 'PAYMENT_INITIALIZATION_IN_PROGRESS', message: 'Initialisation déjà en cours' } } } })
    setup(); await recap(); await clickEnabled(/Payer maintenant/)
    await screen.findByText(/Un paiement est déjà en cours/)
    expect(get.mock.calls.filter(([url]) => url.startsWith('/payments/status/'))).toHaveLength(0)
    const button = screen.queryByRole('button', { name: /Payer maintenant/ })
    if (button) fireEvent.click(button)
    await act(flush)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('traite FAILED comme terminal même avec un statut général en attente', async () => {
    post.mockResolvedValue({ data: { success: true, data: { batchId: 'b1', contributions: [{ id: 'p1' }], status: 'PROCESSING' } } })
    statusResult = async () => ({ data: { data: { statut: 'EN_ATTENTE_CONFIRMATION', paymentStatus: 'FAILED' } } })
    setup(); await recap()
    vi.useFakeTimers()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Payer maintenant/ })); await flush() })
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(screen.getByText('Paiement échoué')).toBeTruthy()
    expect(screen.queryAllByTestId('receipt')).toHaveLength(0)
  })

  it('traite un litige comme terminal même si le fournisseur annonce SUCCESS', async () => {
    post.mockResolvedValue({ data: { success: true, data: { batchId: 'b1', contributions: [{ id: 'p1' }], status: 'PROCESSING' } } })
    statusResult = async () => ({ data: { data: { statut: 'LITIGE', paymentStatus: 'SUCCESS', receiptUrl: '/receipt' } } })
    setup(); await recap(); vi.useFakeTimers()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Payer maintenant/ })); await flush() })
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(screen.getByText('Paiement en litige')).toBeTruthy()
    expect(screen.queryByText(/Paiement confirmé/)).toBeNull()
    expect(screen.queryAllByTestId('receipt')).toHaveLength(0)
  })

  it('conserve le fallback SUCCESS du fournisseur en attente de confirmation et présente le reçu', async () => {
    post.mockResolvedValue({ data: { success: true, data: { batchId: 'b1', contributions: [{ id: 'p1' }], status: 'PROCESSING' } } })
    statusResult = async () => ({ data: { data: { statut: 'EN_ATTENTE_CONFIRMATION', paymentStatus: 'SUCCESS', receiptUrl: '/receipt' } } })
    setup(); await recap(); vi.useFakeTimers()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Payer maintenant/ })); await flush() })
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(screen.getAllByTestId('receipt')).toHaveLength(1)
    expect(screen.getByTestId('receipt').textContent).toContain('p1')
  })

  it('traite ANNULÉ comme un échec même si le fournisseur annonce SUCCESS', async () => {
    post.mockResolvedValue({ data: { success: true, data: { batchId: 'b1', contributions: [{ id: 'p1' }], status: 'PROCESSING' } } })
    statusResult = async () => ({ data: { data: { statut: 'ANNULE', paymentStatus: 'SUCCESS', receiptUrl: '/receipt' } } })
    setup(); await recap(); vi.useFakeTimers()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Payer maintenant/ })); await flush() })
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(screen.getByText('Paiement échoué')).toBeTruthy()
    expect(screen.queryAllByTestId('receipt')).toHaveLength(0)
  })

  it('montre uniquement le reçu confirmé lorsqu’un lot se termine partiellement', async () => {
    post.mockResolvedValue({ data: { success: true, data: { batchId: 'b1', contributions: [{ id: 'p1' }, { id: 'p2' }], status: 'PROCESSING' } } })
    statusResult = async url => ({ data: { data: url.endsWith('p1') ? { statut: 'CONFIRME', paymentStatus: 'SUCCESS' } : { statut: 'ANNULE', paymentStatus: 'FAILED' } } })
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Répartir en deux' }))
    await recap(); vi.useFakeTimers()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Payer maintenant/ })); await flush() })
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(screen.getByText(/Paiement partiellement confirmé/)).toBeTruthy()
    const receipts = screen.getAllByTestId('receipt')
    expect(receipts).toHaveLength(1)
    expect(receipts[0].textContent).toContain('p1')
    expect(receipts[0].textContent).not.toContain('montant 100')
  })

  it('présente un reçu par contribution lorsque toutes les lignes sont confirmées', async () => {
    post.mockResolvedValue({ data: { success: true, data: { batchId: 'b1', contributions: [{ id: 'p1' }, { id: 'p2' }], status: 'PROCESSING' } } })
    statusResult = async () => ({ data: { data: { statut: 'CONFIRME', paymentStatus: 'SUCCESS' } } })
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Répartir en deux' }))
    await recap(); vi.useFakeTimers()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Payer maintenant/ })); await flush() })
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(screen.getAllByTestId('receipt')).toHaveLength(2)
    expect(screen.queryByText('Paiement partiellement confirmé')).toBeNull()
  })
  it('reprend uniquement le statut du paiement simple déjà réservé', async () => {
    post.mockRejectedValue({ response: { status: 409, data: { success: false, error: { code: 'PAYMENT_INITIALIZATION_IN_PROGRESS', message: 'Déjà réservé' }, data: { contributionId: 'existing1' } } } })
    setup(false)
    fireEvent.change(screen.getByLabelText('Membre'), { target: { value: 'm1' } })
    await clickEnabled(/^Suivant$/)
    await clickEnabled(/Mobile Money/)
    await clickEnabled(/^Suivant$/)
    vi.useFakeTimers()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Payer maintenant/ })); await flush() })
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(post).toHaveBeenCalledTimes(1)
    expect(get.mock.calls.some(([url]) => url === '/payments/status/existing1')).toBe(true)
  })

  it('envoie une déclaration espèces sans afficher de reçu acquitté', async () => {
    declare.mockImplementation((_payload, callbacks) => { callbacks.onSuccess(); callbacks.onSettled?.() })
    setup(false)
    fireEvent.change(screen.getByLabelText('Membre'), { target: { value: 'm1' } })
    await clickEnabled(/^Suivant$/)
    await screen.findByText('Collecteur recette (Collecteur)')
    fireEvent.change(screen.getByRole('combobox', { name: /Collecteur/ }), { target: { value: 'c1' } })
    await clickEnabled(/^Suivant$/)
    await clickEnabled(/Envoyer la déclaration/)
    await screen.findByText('Déclaration envoyée')
    expect(declare).toHaveBeenCalledTimes(1)
    expect(post).not.toHaveBeenCalled()
    expect(screen.queryAllByTestId('receipt')).toHaveLength(0)
  })
  it('permet au membre de choisir le collecteur pour une déclaration espèces répartie', async () => {
    declare.mockImplementation((_payload, callbacks) => { callbacks.onSuccess(); callbacks.onSettled?.() })
    setup(true)
    await clickEnabled(/Choisir le moyen de paiement/)
    await screen.findByText('Choisissez le mode de règlement :')
    await clickEnabled(/Espèces/)
    await screen.findByText('Collecteur recette (Collecteur)')

    await clickEnabled(/^Suivant$/)
    expect(await screen.findByText(/Sélectionnez le collecteur/)).toBeTruthy()
    expect(screen.queryByText('Récapitulatif')).toBeNull()

    fireEvent.change(screen.getByRole('combobox', { name: /Collecteur/ }), { target: { value: 'c1' } })
    await clickEnabled(/^Suivant$/)
    expect(screen.getByText('Collecteur recette')).toBeTruthy()
    await clickEnabled(/Envoyer la déclaration/)

    await screen.findByText('Déclaration envoyée')
    expect(declare).toHaveBeenCalledWith(
      { collecteurId: 'c1', allocations: [{ rubriqueId: 'r1', montant: 100 }], note: undefined },
      expect.objectContaining({ onSuccess: expect.any(Function), onError: expect.any(Function) }),
    )
    expect(post).not.toHaveBeenCalled()
  })
  it('arrête le suivi après cinq minutes même si un GET ne répond jamais', async () => {
    post.mockResolvedValue({ data: { success: true, data: { batchId: 'b1', contributions: [{ id: 'p1' }], status: 'PROCESSING' } } })
    statusResult = () => new Promise(() => {})
    setup(); await recap(); vi.useFakeTimers()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Payer maintenant/ })); await flush() })
    await act(async () => { await vi.advanceTimersByTimeAsync(301000) })
    expect(screen.getByText(/Délai expiré|Confirmation toujours en attente/)).toBeTruthy()
    expect(post).toHaveBeenCalledTimes(1)
  })
})
