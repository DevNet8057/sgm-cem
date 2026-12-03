'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, Check, CheckCircle2, Clock, CreditCard, ExternalLink, Heart, Loader2, X } from 'lucide-react'
import api from '@/lib/api'
import { cn, formatAmount, MODE_PAIEMENT_LABELS } from '@/lib/utils'
import { Button } from '@/components/ui/Button'
import { SearchableSelect } from '@/components/ui/SearchableSelect'
import { AllocationEditor, type PaymentAllocation } from '@/components/payments/AllocationEditor'
import { ReceiptSuccessContent } from '@/components/contributions/ReceiptSuccessModal'
import { calculateAmountWithCommission } from '@sgm-cem/shared'
import type { Membre, ModePaiement, Rubrique } from '@/types'

interface PaymentConfig {
  yeliiCommissionRate: number
  mobileMoneyEnabled: boolean
  cashEnabled: boolean
  cardEnabled: boolean
}

type MembreWithCouple = Membre & {
  couple?: { id: string; user: { fullName: string } }
  nomConjoint?: string
}

interface StepperProps {
  membres: Membre[]
  rubriques: Rubrique[]
  onClose: () => void
  onSuccess: () => void
}

const STEPS = ['Sélection', 'Paiement', 'Confirmation']
const PAYMENT_STATUS_POLL_TIMEOUT_MS = 5 * 60 * 1000
const PAYMENT_STATUS_REQUEST_TIMEOUT_MS = 10 * 1000

export function ContributionStepper({ membres, rubriques, onClose, onSuccess }: StepperProps) {
  const queryClient = useQueryClient()
  const {
    data: paymentConfig,
    isLoading: paymentConfigLoading,
    isError: paymentConfigError,
    refetch: refetchPaymentConfig,
  } = useQuery({
    queryKey: ['payments-config'],
    queryFn: async () => (await api.get('/payments/config', { timeout: 10_000 })).data.data as PaymentConfig,
    staleTime: 60_000,
  })
  const paymentConfigValid = !paymentConfigError && isPaymentConfigValid(paymentConfig)
  const commissionRate = paymentConfigValid ? paymentConfig!.yeliiCommissionRate : 0
  const [step, setStep] = useState(0)
  const [membreId, setMembreId] = useState('')
  const [rubriqueId, setRubriqueId] = useState('')
  const [montant, setMontant] = useState('')
  const [modePaiement, setModePaiement] = useState<ModePaiement>('ESPECES')
  const [mobilePhone, setMobilePhone] = useState('')
  const [mobileChannel, setMobileChannel] = useState<'MTN' | 'ORANGE'>('MTN')
  const [error, setError] = useState('')
  const [splitMode, setSplitMode] = useState(false)
  const [allocationBudget, setAllocationBudget] = useState<number | ''>('')
  const [allocations, setAllocations] = useState<PaymentAllocation[]>([])
  const [batchId, setBatchId] = useState<string | null>(null)
  const [batchContributionIds, setBatchContributionIds] = useState<string[]>([])

  const membreOptions = useMemo(
    () => membres.map(m => ({ value: m.id, label: m.user.fullName, sublabel: `${m.memberId} · ${m.profilFinancier}` })),
    [membres]
  )
  const rubriqueOptions = useMemo(
    () => rubriques.filter(r => r.status === 'OUVERTE').map(r => ({ value: r.id, label: r.title, sublabel: r.code })),
    [rubriques]
  )

  const selectedMembre   = membres.find(m => m.id === membreId) as MembreWithCouple | undefined
  const selectedRubrique = rubriques.find(r => r.id === rubriqueId)
  const isCouple         = selectedMembre?.profilFinancier === 'COUPLE'
  const hasLinkedCouple  = isCouple && !!selectedMembre?.couple

  const expectedAmount = useMemo(() => {
    if (!selectedMembre || !selectedRubrique) return undefined
    if (selectedMembre.profilFinancier === 'ETUDIANT') return selectedRubrique.amountEtudiant
    if (selectedMembre.profilFinancier === 'COUPLE')   return selectedRubrique.amountCouple
    return selectedRubrique.amountTravailleur
  }, [selectedMembre, selectedRubrique])

  // Montant split couple (50/50)
  const splitAmount = expectedAmount != null && isCouple ? Math.round(expectedAmount / 2) : null

  const [paymentStatus, setPaymentStatus] = useState<'idle' | 'waiting' | 'redirected' | 'declared' | 'confirmed' | 'partial' | 'dispute' | 'failed' | 'timeout'>('idle')
  const [createdContribId, setCreatedContribId] = useState<string | null>(null)
  const [confirmedContributionIds, setConfirmedContributionIds] = useState<string[]>([])
  const [checkingExistingPayment, setCheckingExistingPayment] = useState(false)
  const [receiptUrl, setReceiptUrl] = useState<string | null>(null)
  const [cardPaymentUrl, setCardPaymentUrl] = useState<string | null>(null)
  const [blockedAttempt, setBlockedAttempt] = useState<string | null>(null)
  const [reviewedPaymentConfig, setReviewedPaymentConfig] = useState<PaymentConfig | null>(null)
  const batchIdempotencyKey = useRef<{ attemptKey: string; key: string } | null>(null)
  const submissionLock = useRef(false)

  const paymentAmount = splitMode
    ? allocations.reduce((total, allocation) => total + allocation.montant, 0)
    : Number(montant)

  const isMobileMoney = ['MTN_MOMO', 'ORANGE_MONEY'].includes(modePaiement)
  const mobileMoneyBreakdown = paymentConfigValid && isMobileMoney && paymentAmount > 0
    ? calculateAmountWithCommission(paymentAmount, commissionRate)
    : null
  const attemptKey = JSON.stringify({
    membreId, rubriqueId, montant: paymentAmount, modePaiement, mobileChannel, mobilePhone,
    allocations: splitMode ? allocations : undefined,
  })
  const disabledMobileMoney = !paymentConfigValid || paymentConfig?.mobileMoneyEnabled !== true
  const disabledCash = !paymentConfigValid || paymentConfig?.cashEnabled !== true
  const disabledCard = !paymentConfigValid || paymentConfig?.cardEnabled !== true
  const receiptContributionIds = batchContributionIds.length > 0
    ? paymentStatus === 'partial' ? confirmedContributionIds : batchContributionIds
    : createdContribId ? [createdContribId] : []

  // Polling du statut paiement mobile (gère plusieurs identifiants en mode réparti).
  // Un lot partage UNE transaction fournisseur mais produit PLUSIEURS contributions
  // à confirmer individuellement — attendre que TOUTES soient dans un état terminal
  // avant d'arrêter le polling, sinon les lignes pas encore synchronisées restent
  // bloquées en attente (plus aucun appel ne les vérifie une fois l'intervalle arrêté).
  useEffect(() => {
    if (paymentStatus !== 'waiting') return
    const identifiers = batchId ? batchContributionIds : createdContribId ? [createdContribId] : []
    if (identifiers.length === 0) return
    const deadline = Date.now() + PAYMENT_STATUS_POLL_TIMEOUT_MS
    let requestInProgress = false
    let disposed = false
    const activeRequests = new Map<AbortController, ReturnType<typeof setTimeout>>()
    const interval = setInterval(async () => {
      if (disposed) return
      if (Date.now() >= deadline) {
        clearInterval(interval)
        setPaymentStatus('timeout')
        return
      }
      if (requestInProgress) return
      requestInProgress = true
      let allTerminal = true
      const confirmedIds: string[] = []
      let anyFailed = false
      let anyDispute = false
      let deadlineReached = false
      try {
        for (const identifier of identifiers) {
          if (Date.now() >= deadline) {
            allTerminal = false
            deadlineReached = true
            break
          }
          const controller = new AbortController()
          const requestTimeout = setTimeout(() => controller.abort(), PAYMENT_STATUS_REQUEST_TIMEOUT_MS)
          activeRequests.set(controller, requestTimeout)
          try {
            const res = await api.get(`/payments/status/${identifier}`, {
              signal: controller.signal,
              timeout: PAYMENT_STATUS_REQUEST_TIMEOUT_MS,
            })
            const data = res.data.data
            const status = data.statut
            const paymentStatusValue = data.paymentStatus
            const providerStatus = data.status
            if (status === 'LITIGE') {
              anyDispute = true
            } else if (status === 'ANNULE') {
              anyFailed = true
            } else if (status === 'CONFIRME') {
              confirmedIds.push(identifier)
              if (!disposed && identifiers.length === 1 && data.receiptUrl) setReceiptUrl(data.receiptUrl)
            } else if (status === 'EN_ATTENTE_CONFIRMATION' || !status) {
              if ([paymentStatusValue, providerStatus].some(value => value === 'SUCCESS' || value === 'CONFIRMED')) {
                confirmedIds.push(identifier)
                if (!disposed && identifiers.length === 1 && data.receiptUrl) setReceiptUrl(data.receiptUrl)
              } else if ([paymentStatusValue, providerStatus].some(value => value === 'FAILED')) {
                anyFailed = true
              } else {
                allTerminal = false
              }
            } else {
              allTerminal = false
            }
          } catch {
            allTerminal = false
          } finally {
            clearTimeout(requestTimeout)
            activeRequests.delete(controller)
          }
        }
      } finally {
        requestInProgress = false
      }
      if (disposed) return
      if (deadlineReached || Date.now() >= deadline) {
        clearInterval(interval)
        setPaymentStatus('timeout')
        return
      }
      if (!allTerminal) {
        return
      }
      clearInterval(interval)
      setConfirmedContributionIds(confirmedIds)
      if (confirmedIds.length === identifiers.length) {
        setPaymentStatus('confirmed')
        await queryClient.invalidateQueries({ queryKey: ['contributions'] })
        await queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] })
      } else if (confirmedIds.length > 0) {
        setPaymentStatus('partial')
        await queryClient.invalidateQueries({ queryKey: ['contributions'] })
        await queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] })
      } else if (anyDispute) {
        setPaymentStatus('dispute')
      } else if (anyFailed) {
        setPaymentStatus('failed')
      }
    }, Math.max(5_000, identifiers.length * 1_000))
    return () => {
      disposed = true
      clearInterval(interval)
      for (const [controller, requestTimeout] of activeRequests) {
        clearTimeout(requestTimeout)
        controller.abort()
      }
      activeRequests.clear()
    }
  }, [paymentStatus, batchId, batchContributionIds, createdContribId, queryClient])

  const create = useMutation({
    mutationFn: async () => {
      if (!paymentConfigValid) {
        throw new Error('La configuration des paiements n’est pas disponible ou valide. Réessayez avant de continuer.')
      }
      if (blockedAttempt === attemptKey) {
        throw new Error('Une demande existe déjà pour ces informations. Vérifiez son statut avant de recommencer.')
      }
      let freshConfig: PaymentConfig
      try {
        const refreshed = await refetchPaymentConfig()
        if (refreshed.isError || !isPaymentConfigValid(refreshed.data)) {
          throw new Error('La configuration reçue est invalide.')
        }
        freshConfig = refreshed.data
      } catch {
        throw new Error('Impossible de vérifier la configuration des paiements. Aucun paiement n’a été lancé. Réessayez.')
      }
      queryClient.setQueryData(['payments-config'], freshConfig)

      const relevantModeEnabled = isPaymentModeEnabled(modePaiement, freshConfig)
      const reviewedBreakdown = isMobileMoney && reviewedPaymentConfig
        ? calculateAmountWithCommission(paymentAmount, reviewedPaymentConfig.yeliiCommissionRate)
        : null
      const freshBreakdown = isMobileMoney
        ? calculateAmountWithCommission(paymentAmount, freshConfig.yeliiCommissionRate)
        : null
      const pricingChanged = isMobileMoney && (
        !reviewedPaymentConfig ||
        reviewedPaymentConfig.yeliiCommissionRate !== freshConfig.yeliiCommissionRate ||
        reviewedBreakdown?.commissionAmount !== freshBreakdown?.commissionAmount ||
        reviewedBreakdown?.totalToPay !== freshBreakdown?.totalToPay
      )
      if (!relevantModeEnabled || pricingChanged) {
        setReviewedPaymentConfig(freshConfig)
        throw new Error('Les frais ou la configuration ont changé. Vérifiez le récapitulatif mis à jour puis confirmez de nouveau.')
      }
      setCheckingExistingPayment(false)
      if (splitMode) {
        if (!batchIdempotencyKey.current || batchIdempotencyKey.current.attemptKey !== attemptKey) {
          batchIdempotencyKey.current = {
            attemptKey,
            key: typeof crypto !== 'undefined' && crypto.randomUUID
              ? crypto.randomUUID()
              : `contrib-batch-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          }
        }
        return api.post('/payments/batches/initiate', {
          idempotencyKey: batchIdempotencyKey.current.key,
          membreId,
          budgetAmount: Number(allocationBudget),
          allocations,
          modePaiement: isMobileMoney ? 'YELII' : modePaiement === 'CARTE_VISA' ? 'CARTE_VISA' : 'ESPECES',
          ...(isMobileMoney ? { mobileMoneyPhone: mobilePhone, paymentChannel: mobileChannel } : {}),
          // Pas de champ téléphone dédié Carte dans ce stepper — le serveur
          // retombe sur le téléphone déjà enregistré du membre (voir
          // /payments/batches/initiate), comme le fait déjà /payments/initiate
          // pour le mode Carte non réparti.
        })
      }
      // Yelii handles both MTN and Orange Money
      const effectivePaymentMode = ['MTN_MOMO', 'ORANGE_MONEY'].includes(modePaiement) ? 'YELII' : modePaiement
      return api.post('/payments/initiate', {
        membreId,
        rubriqueId,
        montant: Number(montant),
        modePaiement: effectivePaymentMode,
        ...(isMobileMoney ? { mobileMoneyPhone: mobilePhone, paymentChannel: mobileChannel } : {}),
      })
    },
    onSuccess: async (res) => {
      if (!res.data?.success) {
        const failure = readApiError(res.data?.error)
        if (failure.code === 'PAYMENT_INITIALIZATION_IN_PROGRESS') {
          setBlockedAttempt(attemptKey)
          const existingId = res.data?.data?.contributionId
          if (typeof existingId === 'string' && existingId) {
            setCreatedContribId(existingId)
            setCheckingExistingPayment(true)
            setPaymentStatus('waiting')
          }
        }
        setError(failure.message ?? 'Enregistrement impossible')
        return
      }
      const contrib = res.data.data
      const returnedContributionIds = Array.isArray(contrib.contributions)
        ? contrib.contributions.map((c: { id?: string }) => c.id).filter((id: string | undefined): id is string => Boolean(id))
        : []
      if (contrib.batchId) setBatchId(contrib.batchId)
      if (returnedContributionIds.length > 0) setBatchContributionIds(returnedContributionIds)
      setCreatedContribId(contrib.contributionId ?? contrib.id ?? returnedContributionIds[0])
      if (contrib.receiptUrl) setReceiptUrl(contrib.receiptUrl)
      if (contrib.paymentUrl) setCardPaymentUrl(contrib.paymentUrl)

      await queryClient.invalidateQueries({ queryKey: ['contributions'] })
      await queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] })
      await queryClient.invalidateQueries({ queryKey: ['monthly-stats'] })
      await queryClient.invalidateQueries({ queryKey: ['rubriques'] })

      if (isMobileMoney && (contrib.status === 'PROCESSING' || contrib.paymentStatus === 'PROCESSING' || contrib.status === 'PENDING')) {
        setPaymentStatus('waiting')
      } else if (modePaiement === 'CARTE_VISA' && contrib.paymentUrl) {
        setPaymentStatus('redirected')
      } else if (contrib.status === 'SUCCESS' || contrib.status === 'CONFIRMED' || contrib.paymentStatus === 'SUCCESS') {
        if (returnedContributionIds.length > 0) setConfirmedContributionIds(returnedContributionIds)
        setPaymentStatus('confirmed')
      } else if (splitMode && modePaiement === 'ESPECES' && contrib.status === 'PENDING') {
        setPaymentStatus('declared')
      } else if (!isMobileMoney && modePaiement !== 'CARTE_VISA') {
        // Espèces réparties (déclaration humaine) : pas de statut PROCESSING/SUCCESS immédiat côté batch.
        setPaymentStatus(splitMode ? 'declared' : 'confirmed')
      }
    },
    onError: (err: unknown) => {
      const e = err as { response?: { data?: { error?: unknown; data?: { contributionId?: unknown } } }; message?: string }
      const failure = readApiError(e.response?.data?.error)
      if (failure.code === 'PAYMENT_INITIALIZATION_IN_PROGRESS') {
        setBlockedAttempt(attemptKey)
        const existingId = e.response?.data?.data?.contributionId
        if (typeof existingId === 'string' && existingId) {
          setCreatedContribId(existingId)
          setCheckingExistingPayment(true)
          setPaymentStatus('waiting')
        }
      }
      setError(failure.message ?? e.message ?? 'Enregistrement impossible')
    },
  })

  function submitPayment() {
    if (submissionLock.current || create.isPending) return
    submissionLock.current = true
    create.mutate(undefined, { onSettled: () => { submissionLock.current = false } })
  }

  function goNext() {
    setError('')
    if (step === 0) {
      if (!membreId) { setError('Sélectionnez un membre'); return }
      if (splitMode) {
        if (typeof allocationBudget !== 'number' || allocationBudget <= 0 || allocations.length === 0 || paymentAmount > allocationBudget) {
          setError('Vérifiez le budget et la répartition des rubriques')
          return
        }
      } else {
        if (!rubriqueId) { setError('Sélectionnez une rubrique'); return }
        if (!montant || Number(montant) <= 0) { setError('Entrez un montant valide'); return }
      }
    }
    if (step === 1) {
      if (!paymentConfigValid) {
        setError('La configuration des paiements n’est pas disponible ou valide. Réessayez avant de continuer.')
        return
      }
      if ((isMobileMoney && disabledMobileMoney) || (modePaiement === 'ESPECES' && disabledCash) || (modePaiement === 'CARTE_VISA' && disabledCard)) {
        setError('Ce mode de paiement est temporairement désactivé.')
        return
      }
      if (isMobileMoney && !mobilePhone) {
        setError('Renseignez le numéro du payeur');
        return
      }
      setReviewedPaymentConfig(paymentConfig!)
    }
    setStep(s => s + 1)
  }

  return (
    <div className="fixed inset-0 z-500 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => { if (!create.isPending) onClose() }} />
      <div className="relative w-full max-w-xl max-h-[calc(100dvh-2rem)] bg-white rounded-[24px] shadow-cem-xl animate-modal-in overflow-hidden flex flex-col">

        {/* Header */}
        <div className="shrink-0 flex items-center justify-between px-6 pt-5 pb-4 border-b border-gray-100">
          <div>
            <h2 className="font-display font-semibold text-[#0F4A0F] text-xl">Enregistrer un paiement</h2>
            <p className="text-xs text-gray-400 mt-0.5">Étape {step + 1} sur {STEPS.length}</p>
          </div>
        <button type="button" onClick={onClose} disabled={create.isPending} aria-label="Fermer" className="w-8 h-8 flex items-center justify-center rounded-[8px] text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-colors disabled:opacity-50">
            <X size={16} />
          </button>
        </div>

        {/* Progress stepper */}
        <div className="shrink-0 flex items-center gap-2 px-6 py-4 border-b border-gray-50">
          {STEPS.map((label, i) => (
            <div key={i} className="flex items-center gap-2 flex-1">
              <div className={cn(
                'w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0 transition-all',
                i < step  ? 'bg-[#1A6B1A] text-white'   :
                i === step ? 'bg-[#F5C400] text-[#0F4A0F]' :
                             'bg-gray-100 text-gray-400'
              )}>
                {i < step ? <Check size={12} /> : i + 1}
              </div>
              <span className={cn(
                'text-[11px] font-semibold hidden sm:block',
                i === step ? 'text-[#0F4A0F]' : i < step ? 'text-[#1A6B1A]' : 'text-gray-400'
              )}>{label}</span>
              {i < STEPS.length - 1 && (
                <div className={cn('flex-1 h-0.5 rounded mx-1', i < step ? 'bg-[#1A6B1A]' : 'bg-gray-200')} />
              )}
            </div>
          ))}
        </div>

        {/* Step content */}
        <div className="px-6 py-5 min-h-0 flex-1 overflow-y-auto">

          {/* ── Step 0 : Bénéficiaire ── */}
          {step === 0 && (
            <div className="space-y-4">
              {/* Membre */}
              <div>
                <SearchableSelect
                  label="Membre"
                  required
                  placeholder="Rechercher par nom ou matricule…"
                  value={membreId}
                  onChange={setMembreId}
                  options={membreOptions}
                  emptyText="Aucun membre trouvé"
                />
                {selectedMembre && (
                  <div className="mt-2 space-y-1.5">
                    <div className="flex items-center gap-2 rounded-[10px] bg-[#E8F5E8] border border-[#1A6B1A]/20 px-3 py-2">
                      <CheckCircle2 size={14} className="text-[#1A6B1A] shrink-0" />
                      <span className="text-sm font-semibold text-[#0F4A0F]">{selectedMembre.user.fullName}</span>
                      <span className="text-xs text-gray-500 ml-auto">{selectedMembre.profilFinancier}</span>
                    </div>
                    {/* Afficher le couple lié */}
                    {isCouple && selectedMembre.couple && (
                      <div className="flex items-center gap-2 rounded-[10px] bg-pink-50 border border-pink-200 px-3 py-2">
                        <Heart size={13} className="text-pink-500 shrink-0" fill="currentColor" />
                        <span className="text-sm text-pink-700">Conjoint(e) : <strong>{selectedMembre.couple.user.fullName}</strong></span>
                      </div>
                    )}
                    {isCouple && selectedMembre.nomConjoint && !selectedMembre.couple && (
                      <div className="flex items-center gap-2 rounded-[10px] bg-pink-50 border border-pink-200 px-3 py-2">
                        <Heart size={13} className="text-pink-400 shrink-0" />
                        <span className="text-sm text-pink-600 italic">{selectedMembre.nomConjoint}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Répartition multi-rubriques */}
              <label className="flex items-center gap-2.5 cursor-pointer select-none rounded-[10px] bg-[#E8F5E8] border border-[#1A6B1A]/20 px-4 py-3">
                <input
                  type="checkbox"
                  checked={splitMode}
                  onChange={e => { setSplitMode(e.target.checked); setError('') }}
                  className="w-4 h-4 accent-[#1A6B1A]"
                />
                <div>
                  <p className="text-sm font-semibold text-[#0F4A0F]">Répartir ce paiement sur plusieurs rubriques</p>
                  <p className="text-xs text-[#1A6B1A]">Saisissez un montant total puis partagez-le entre les rubriques — le reste à affecter s&apos;affiche en direct.</p>
                </div>
              </label>

              {!splitMode && (
                <>
                  {/* Rubrique */}
                  <SearchableSelect
                    label="Rubrique"
                    required
                    placeholder="Rechercher une rubrique…"
                    value={rubriqueId}
                    onChange={rid => {
                      setRubriqueId(rid)
                      const r = rubriques.find(r => r.id === rid)
                      if (r && selectedMembre) {
                        const amt = selectedMembre.profilFinancier === 'ETUDIANT' ? r.amountEtudiant
                          : selectedMembre.profilFinancier === 'COUPLE' ? r.amountCouple : r.amountTravailleur
                        if (amt != null) setMontant(String(amt))
                      }
                    }}
                    options={rubriqueOptions}
                    emptyText="Aucune rubrique ouverte"
                  />

                  {/* Montant */}
                  <div>
                    <label className="text-xs font-semibold text-gray-600 block mb-1.5">Montant (FCFA) <span className="text-red-500">*</span></label>
                    <input type="number" value={montant} onChange={e => setMontant(e.target.value)} placeholder="0"
                      className="w-full px-3 py-2.5 border border-gray-200 rounded-[10px] text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#1A6B1A]/30" />
                    {expectedAmount != null && (
                      <p className="text-xs text-[#1A6B1A] mt-1">Attendu : <strong>{formatAmount(expectedAmount)}</strong></p>
                    )}
                    {/* Split couple */}
                    {hasLinkedCouple && splitAmount != null && Number(montant) > 0 && (
                      <div className="mt-2 rounded-[8px] bg-pink-50 border border-pink-200 px-2.5 py-2 text-xs text-pink-700 space-y-0.5">
                        <p className="font-semibold flex items-center gap-1"><Heart size={10} fill="currentColor" /> Split couple automatique :</p>
                        <p>{selectedMembre?.user.fullName} → {formatAmount(Math.round(Number(montant) / 2))}</p>
                        <p>{selectedMembre?.couple?.user.fullName} → {formatAmount(Number(montant) - Math.round(Number(montant) / 2))}</p>
                      </div>
                    )}
                  </div>
                </>
              )}

              {splitMode && (
                <AllocationEditor
                  budget={allocationBudget}
                  allocations={allocations}
                  rubriques={rubriques.filter(r => r.status === 'OUVERTE').map(r => ({ id: r.id, title: r.title, code: r.code }))}
                  onBudgetChange={value => { setAllocationBudget(value); setError('') }}
                  onAllocationsChange={value => { setAllocations(value); setError('') }}
                  onNext={goNext}
                  nextLabel="Suivant — Choisir le mode de paiement"
                  disabled={create.isPending}
                />
              )}
            </div>
          )}

          {/* ── Step 1 : Mode de paiement ── */}
          {step === 1 && (
            <div className="space-y-4">
              <p className="text-sm text-gray-500 mb-2">Choisissez le mode de règlement :</p>

              {!paymentConfigValid && (
                <div className="rounded-[12px] border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" role="status">
                  <p>{paymentConfigLoading ? 'Vérification de la configuration des paiements…' : 'La configuration des paiements est indisponible ou invalide. Aucun paiement ne peut être lancé.'}</p>
                  {!paymentConfigLoading && (
                    <button type="button" onClick={() => void refetchPaymentConfig()} className="mt-2 font-semibold underline underline-offset-2">
                      Réessayer la vérification
                    </button>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                {/* MTN MoMo */}
                <button type="button"
                  onClick={() => {
                    if (modePaiement !== 'MTN_MOMO' || mobileChannel !== 'MTN') setError('')
                    setMobileChannel('MTN')
                    setModePaiement('MTN_MOMO')
                  }}
                  disabled={disabledMobileMoney || create.isPending}
                  aria-disabled={disabledMobileMoney || create.isPending}
                  aria-pressed={isMobileMoney && mobileChannel === 'MTN'}
                  className={cn(
                    'flex flex-col items-center gap-2 rounded-[16px] border-2 p-4 transition-all disabled:cursor-not-allowed disabled:opacity-50',
                    isMobileMoney && mobileChannel === 'MTN'
                      ? 'border-[#FFD100] shadow-cem bg-[#FFFBEB]'
                      : 'border-gray-200 hover:border-gray-300 bg-white'
                  )}>
                  <span className="text-3xl">🟡</span>
                  <span className="text-sm font-semibold text-gray-800">MTN MoMo</span>
                  {isMobileMoney && mobileChannel === 'MTN' && (
                    <span className="w-5 h-5 rounded-full bg-[#FFD100] flex items-center justify-center">
                      <Check size={10} className="text-black" />
                    </span>
                  )}
                  {disabledMobileMoney && <span className="text-[11px] text-gray-500">Temporairement indisponible</span>}
                </button>

                {/* Orange Money */}
                <button type="button"
                  onClick={() => {
                    if (modePaiement !== 'ORANGE_MONEY' || mobileChannel !== 'ORANGE') setError('')
                    setMobileChannel('ORANGE')
                    setModePaiement('ORANGE_MONEY')
                  }}
                  disabled={disabledMobileMoney || create.isPending}
                  aria-disabled={disabledMobileMoney || create.isPending}
                  aria-pressed={isMobileMoney && mobileChannel === 'ORANGE'}
                  className={cn(
                    'flex flex-col items-center gap-2 rounded-[16px] border-2 p-4 transition-all disabled:cursor-not-allowed disabled:opacity-50',
                    isMobileMoney && mobileChannel === 'ORANGE'
                      ? 'border-[#FF6600] shadow-cem bg-[#FFF7ED]'
                      : 'border-gray-200 hover:border-gray-300 bg-white'
                  )}>
                  <span className="text-3xl">🟠</span>
                  <span className="text-sm font-semibold text-gray-800">Orange Money</span>
                  {isMobileMoney && mobileChannel === 'ORANGE' && (
                    <span className="w-5 h-5 rounded-full bg-[#FF6600] flex items-center justify-center">
                      <Check size={10} className="text-white" />
                    </span>
                  )}
                  {disabledMobileMoney && <span className="text-[11px] text-gray-500">Temporairement indisponible</span>}
                </button>

                {/* Carte */}
                <button type="button"
                  onClick={() => {
                    if (modePaiement !== 'CARTE_VISA') setError('')
                    setModePaiement('CARTE_VISA')
                  }}
                  disabled={disabledCard || create.isPending}
                  aria-disabled={disabledCard || create.isPending}
                  aria-pressed={modePaiement === 'CARTE_VISA'}
                  className={cn(
                    'flex flex-col items-center gap-2 rounded-[16px] border-2 p-4 transition-all disabled:cursor-not-allowed disabled:opacity-50',
                    modePaiement === 'CARTE_VISA'
                      ? 'border-[#1A6B1A] shadow-cem bg-[#F0FDF4]'
                      : 'border-gray-200 hover:border-gray-300 bg-white'
                  )}>
                  <span className="text-3xl">💳</span>
                  <span className="text-sm font-semibold text-gray-800">Carte</span>
                  {modePaiement === 'CARTE_VISA' && (
                    <span className="w-5 h-5 rounded-full bg-[#1A6B1A] flex items-center justify-center">
                      <Check size={10} className="text-white" />
                    </span>
                  )}
                  {disabledCard && <span className="text-[11px] text-gray-500">Temporairement indisponible</span>}
                </button>

                {/* Espèces */}
                <button
                  type="button"
                  onClick={() => {
                    if (modePaiement !== 'ESPECES') setError('')
                    setModePaiement('ESPECES')
                  }}
                  disabled={disabledCash || create.isPending}
                  aria-disabled={disabledCash || create.isPending}
                  aria-pressed={modePaiement === 'ESPECES'}
                  className={cn(
                    'flex flex-col items-center gap-2 rounded-[16px] border-2 p-4 transition-all disabled:cursor-not-allowed disabled:opacity-50',
                    modePaiement === 'ESPECES'
                      ? 'border-[#1A6B1A] shadow-cem bg-[#F0FDF4]'
                      : 'border-gray-200 hover:border-gray-300 bg-white'
                  )}>
                  <span className="text-3xl">💵</span>
                  <span className="text-sm font-semibold text-gray-800">Espèces</span>
                  {modePaiement === 'ESPECES' && (
                    <span className="w-5 h-5 rounded-full bg-[#1A6B1A] flex items-center justify-center">
                      <Check size={10} className="text-white" />
                    </span>
                  )}
                  {disabledCash && <span className="text-[11px] text-gray-500">Temporairement indisponible</span>}
                </button>
              </div>

              {isMobileMoney && (
                <div className="rounded-[12px] bg-yellow-50 border border-yellow-200 p-3 space-y-2">
                  <p className="text-xs font-semibold text-yellow-800 flex items-center gap-1.5">
                    <AlertCircle size={13} /> Paiement Mobile Money via Yelii
                  </p>

                  <input
                    value={mobilePhone}
                    onChange={e => setMobilePhone(e.target.value)}
                    placeholder="Numéro du payeur (6XXXXXXXX)"
                    className="w-full px-3 py-2 border border-yellow-300 rounded-[8px] text-sm bg-white focus:outline-none focus:ring-2 focus:ring-yellow-400/40" />
                  <p className="text-[11px] text-yellow-700">
                    Yelii va envoyer une demande USSD sur ce numéro. Le payeur devra entrer son code PIN pour confirmer.
                  </p>
                </div>
              )}

              {modePaiement === 'ESPECES' && (
                <div className="rounded-[12px] bg-gray-50 border border-gray-200 p-3">
                  <p className="text-xs text-gray-600">
                    {splitMode
                      ? 'La déclaration répartie sera attribuée au collecteur qui enregistre l’opération et restera en attente de confirmation.'
                      : 'La contribution sera enregistrée comme reçue par la personne qui la saisit. Un reçu sera disponible après confirmation.'}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* ── Step 2 : Récapitulatif ── */}
          {step === 2 && (
            <div className="space-y-4">
              {!paymentConfigValid && (
                <div className="rounded-[12px] border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" role="alert">
                  <p>La configuration des paiements n’est plus disponible. Aucun paiement ne sera envoyé tant que les frais et les modes actifs ne sont pas vérifiés.</p>
                  <button type="button" onClick={() => void refetchPaymentConfig()} className="mt-2 font-semibold underline underline-offset-2">
                    Réessayer la vérification
                  </button>
                </div>
              )}
              <div className="rounded-[14px] bg-gray-50 border border-gray-200 p-4 space-y-3">
                <h3 className="font-display font-semibold text-[#0F4A0F] text-lg mb-2">Récapitulatif</h3>
                <Row label="Membre" value={selectedMembre?.user.fullName ?? '—'} />
                <Row label="Profil" value={selectedMembre?.profilFinancier ?? '—'} />
                {splitMode ? (
                  <div className="space-y-1.5">
                    {allocations.map(allocation => {
                      const rubrique = rubriques.find(r => r.id === allocation.rubriqueId)
                      return <Row key={allocation.rubriqueId} label={rubrique ? `${rubrique.code} — ${rubrique.title}` : 'Rubrique'} value={formatAmount(allocation.montant)} />
                    })}
                  </div>
                ) : (
                  <Row label="Rubrique" value={selectedRubrique ? `${selectedRubrique.code} — ${selectedRubrique.title}` : '—'} />
                )}
                <Row label="Montant de la contribution" value={formatAmount(paymentAmount)} highlight={!mobileMoneyBreakdown} />
                <Row label="Mode" value={isMobileMoney ? `Paiement mobile - ${MODE_PAIEMENT_LABELS[modePaiement]}` : MODE_PAIEMENT_LABELS[modePaiement]} />
                {isMobileMoney && mobilePhone && <Row label="Tél. MoMo" value={mobilePhone} />}
              </div>

              {mobileMoneyBreakdown && (
                <div className="rounded-[14px] bg-[#FFFBEB] border border-[#F5C400]/50 p-4 space-y-2">
                  <h3 className="text-xs font-bold text-[#8A6D00] uppercase tracking-wide">Détail du paiement Mobile Money</h3>
                  <Row label="Montant de la contribution" value={formatAmount(mobileMoneyBreakdown.dueAmount)} />
                  <Row label={`Frais de transaction (${(commissionRate * 100).toLocaleString('fr-FR')}%)`} value={formatAmount(mobileMoneyBreakdown.commissionAmount)} />
                  <div className="border-t border-[#F5C400]/50 pt-2">
                    <Row label="Total débité" value={formatAmount(mobileMoneyBreakdown.totalToPay)} highlight />
                  </div>
                  <p className="text-[11px] text-[#8A6D00]">Les frais sont ajoutés au montant de la contribution et restent à la charge du payeur.</p>
                </div>
              )}

              {/* Aperçu split couple */}
              {!splitMode && hasLinkedCouple && splitAmount != null && (
                <div className="rounded-[12px] bg-pink-50 border border-pink-200 p-3 space-y-2">
                  <p className="text-xs font-semibold text-pink-700 flex items-center gap-1.5">
                    <Heart size={12} fill="currentColor" /> Répartition couple (automatique)
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-[8px] bg-white border border-pink-100 px-3 py-2 text-center">
                      <p className="text-[11px] text-gray-500 truncate">{selectedMembre?.user.fullName}</p>
                      <p className="font-mono font-bold text-sm text-[#1A6B1A]">{formatAmount(splitAmount)}</p>
                    </div>
                    <div className="rounded-[8px] bg-white border border-pink-100 px-3 py-2 text-center">
                      <p className="text-[11px] text-gray-500 truncate">{selectedMembre?.couple?.user.fullName}</p>
                      <p className="font-mono font-bold text-sm text-[#1A6B1A]">{formatAmount(Number(montant) - splitAmount)}</p>
                    </div>
                  </div>
                  <p className="text-[10px] text-pink-600">Le système créera une contribution séparée dans le compte de chaque conjoint pour les statistiques.</p>
                </div>
              )}

              <div className="flex items-start gap-2 rounded-[12px] bg-[#E8F5E8] border border-[#1A6B1A]/20 px-3 py-2.5 text-xs text-[#0F4A0F]">
                <CheckCircle2 size={14} className="mt-0.5 shrink-0" />
                Un reçu PDF sera généré automatiquement après confirmation du paiement.
              </div>

              {error && (
                <div className="flex items-center gap-2 rounded-[10px] bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
                  <AlertCircle size={14} className="shrink-0" />
                  {error}
                </div>
              )}
              {blockedAttempt === attemptKey && (
                <p className="text-xs text-amber-800" role="status">
                  Aucune nouvelle demande ne sera envoyée avec ces mêmes informations. Vérifiez d&apos;abord l&apos;historique des contributions ou demandez au trésorier de contrôler le statut.
                </p>
              )}
            </div>
          )}

          {error && step < 2 && (
            <p className="mt-3 text-sm text-red-600 flex items-center gap-1.5">
              <AlertCircle size={13} /> {error}
            </p>
          )}

          {/* ── Attente paiement mobile ── */}
          {paymentStatus === 'waiting' && (
            <div className="py-8 text-center border-t border-gray-100">
              <div className="w-16 h-16 rounded-full bg-yellow-50 flex items-center justify-center mx-auto mb-4 animate-pulse">
                <Clock size={28} className="text-yellow-600" />
              </div>
              <h3 className="font-display font-semibold text-[#0F4A0F] text-xl mb-2">
                {checkingExistingPayment ? 'Paiement déjà réservé' : 'Demande envoyée'}
              </h3>
              {checkingExistingPayment ? (
                <p className="text-sm text-gray-500 mb-4">Une demande précédente existe pour ce paiement. Nous vérifions son statut sans envoyer de nouvelle demande ni relancer Yelii.</p>
              ) : (
                <>
                  <p className="text-sm text-gray-500 mb-1">
                    Une demande {modePaiement === 'MTN_MOMO' ? 'MTN MoMo' : 'Orange Money'} a été envoyée sur<br />
                    <strong>{mobilePhone}</strong>
                  </p>
                  <p className="text-xs text-gray-400 mb-4">Entrez votre code PIN sur votre téléphone pour valider le paiement.</p>
                </>
              )}
              <div className="flex items-center justify-center gap-2 text-sm text-gray-500">
                <Loader2 size={14} className="animate-spin" />
                En attente de confirmation…
              </div>
            </div>
          )}

          {paymentStatus === 'redirected' && cardPaymentUrl && (
            <div className="py-8 text-center border-t border-gray-100">
              <div className="w-16 h-16 rounded-full bg-blue-50 flex items-center justify-center mx-auto mb-4">
                <ExternalLink size={28} className="text-blue-600" />
              </div>
              <h3 className="font-display font-semibold text-[#0F4A0F] text-xl mb-2">Paiement sécurisé par carte</h3>
              <p className="text-sm text-gray-600 mb-4">Finalisez le paiement sur la page sécurisée du prestataire. La contribution ne sera confirmée qu&apos;après vérification du paiement.</p>
              <a href={cardPaymentUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-[10px] bg-[#1A6B1A] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#0F4A0F]">
                <ExternalLink size={14} /> Ouvrir le paiement sécurisé
              </a>
            </div>
          )}

          {paymentStatus === 'confirmed' && (
            <div className="py-8 text-center border-t border-gray-100">
              <div className="rounded-[14px] bg-[#0F172A] px-4 py-5">
                {receiptContributionIds.map(id => (
                  <ReceiptSuccessContent
                    key={id}
                    contributionId={id}
                    initialReceiptUrl={receiptContributionIds.length === 1 ? receiptUrl : null}
                    memberName={selectedMembre?.user.fullName}
                    amount={receiptContributionIds.length === 1 && batchContributionIds.length === 0 ? paymentAmount : undefined}
                    rubriqueLabel={splitMode ? undefined : selectedRubrique?.title}
                  />
                ))}
                {receiptContributionIds.length === 0 && (
                  <p className="text-sm text-white">Votre contribution a été enregistrée et confirmée.</p>
                )}
              </div>
            </div>
          )}

          {paymentStatus === 'partial' && (
            <div className="py-8 text-center border-t border-gray-100">
              <div className="rounded-[14px] bg-amber-50 border border-amber-200 px-4 py-3 mb-4 text-left">
                <h3 className="font-semibold text-amber-800 mb-1">Paiement partiellement confirmé</h3>
                <p className="text-sm text-amber-900">Certaines contributions du lot restent refusées ou annulées. Les reçus ci-dessous concernent uniquement les contributions confirmées. Vérifiez les autres lignes dans l&apos;historique avant toute nouvelle opération.</p>
              </div>
              <div className="rounded-[14px] bg-[#0F172A] px-4 py-5 space-y-4">
                {receiptContributionIds.map(id => (
                  <ReceiptSuccessContent key={id} contributionId={id} memberName={selectedMembre?.user.fullName} />
                ))}
              </div>
            </div>
          )}

          {paymentStatus === 'declared' && (
            <div className="py-8 text-center border-t border-gray-100">
              <div className="w-16 h-16 rounded-full bg-amber-50 flex items-center justify-center mx-auto mb-4">
                <Clock size={28} className="text-amber-600" />
              </div>
              <h3 className="font-display font-semibold text-[#0F4A0F] text-xl mb-2">Déclaration enregistrée</h3>
              <p className="text-sm text-gray-600">La contribution en espèces est en attente de confirmation. Le reçu sera disponible après validation.</p>
            </div>
          )}
          {paymentStatus === 'dispute' && (
            <div className="py-6 text-center border-t border-gray-100">
              <div className="w-16 h-16 rounded-full bg-amber-50 flex items-center justify-center mx-auto mb-4">
                <AlertCircle size={28} className="text-amber-600" />
              </div>
              <h3 className="font-semibold text-amber-800 mb-2">Paiement en litige</h3>
              <p className="text-sm text-gray-600 mb-4">Le paiement nécessite une vérification. Aucun reçu n&apos;est disponible pour le moment. Consultez l&apos;historique ou contactez le trésorier.</p>
              <Button onClick={onSuccess}>Fermer et revenir à l&apos;historique</Button>
            </div>
          )}
          {paymentStatus === 'failed' && (
            <div className="py-6 text-center border-t border-gray-100">
              <div className="w-16 h-16 rounded-full bg-red-50 flex items-center justify-center mx-auto mb-4">
                <AlertCircle size={28} className="text-red-500" />
              </div>
              <h3 className="font-semibold text-red-700 mb-2">Paiement refusé ou annulé</h3>
              <p className="text-sm text-gray-500 mb-4">La demande de paiement n&apos;a pas abouti.</p>
              <Button variant="danger" onClick={onClose}>Fermer</Button>
            </div>
          )}

          {paymentStatus === 'timeout' && (
            <div className="py-6 text-center border-t border-gray-100">
              <div className="w-16 h-16 rounded-full bg-amber-50 flex items-center justify-center mx-auto mb-4">
                <Clock size={28} className="text-amber-600" />
              </div>
              <h3 className="font-semibold text-amber-800 mb-2">Confirmation toujours en attente</h3>
              <p className="text-sm text-gray-600">La vérification automatique a dépassé son délai. Ne relancez pas ce paiement : contrôlez son statut dans l&apos;historique des contributions ou auprès du trésorier.</p>
            </div>
          )}

        </div>

        {/* Footer */}
        {paymentStatus === 'idle' && (
          <div className="shrink-0 flex items-center justify-between gap-3 px-6 py-4 border-t border-gray-100 bg-gray-50/50">
            <Button variant="ghost" disabled={create.isPending} onClick={step === 0 ? onClose : () => setStep(s => s - 1)}>
              {step === 0 ? 'Annuler' : '← Retour'}
            </Button>
            {step < 2 ? (
              (step === 0 && splitMode) ? <span /> : <Button disabled={step === 1 && !paymentConfigValid} onClick={goNext}>Suivant →</Button>
            ) : (
              <Button loading={create.isPending} disabled={!paymentConfigValid || blockedAttempt === attemptKey || (isMobileMoney && disabledMobileMoney) || (modePaiement === 'ESPECES' && disabledCash) || (modePaiement === 'CARTE_VISA' && disabledCard)} onClick={submitPayment}>
                <CreditCard size={14} />
                Confirmer & Enregistrer
              </Button>
            )}
          </div>
        )}
        {paymentStatus === 'confirmed' && (
          <div className="shrink-0 flex justify-end px-6 py-4 border-t border-gray-100 bg-gray-50/50">
            <Button onClick={onSuccess}>Terminer</Button>
          </div>
        )}
        {paymentStatus === 'declared' && (
          <div className="shrink-0 flex justify-end px-6 py-4 border-t border-gray-100 bg-gray-50/50">
            <Button onClick={onSuccess}>Terminer</Button>
          </div>
        )}
        {['redirected', 'partial', 'dispute', 'timeout'].includes(paymentStatus) && (
          <div className="shrink-0 flex justify-end px-6 py-4 border-t border-gray-100 bg-gray-50/50">
            <Button onClick={onSuccess}>Fermer et revenir à l&apos;historique</Button>
          </div>
        )}
      </div>
    </div>
  )
}

function readApiError(raw: unknown): { code?: string; message?: string } {
  if (typeof raw === 'string') return { message: raw }
  if (!raw || typeof raw !== 'object') return {}
  const error = raw as { code?: unknown; message?: unknown; error?: unknown }
  if (typeof error.error === 'object' && error.error) return readApiError(error.error)
  return {
    code: typeof error.code === 'string' ? error.code : undefined,
    message: typeof error.message === 'string' ? error.message : undefined,
  }
}

function isPaymentConfigValid(config: PaymentConfig | undefined | null): config is PaymentConfig {
  return Boolean(
    config &&
    typeof config.mobileMoneyEnabled === 'boolean' &&
    typeof config.cashEnabled === 'boolean' &&
    typeof config.cardEnabled === 'boolean' &&
    Number.isFinite(config.yeliiCommissionRate) &&
    config.yeliiCommissionRate >= 0 &&
    config.yeliiCommissionRate < 1
  )
}

function isPaymentModeEnabled(mode: ModePaiement, config: PaymentConfig): boolean {
  if (mode === 'MTN_MOMO' || mode === 'ORANGE_MONEY' || mode === 'YELII') return config.mobileMoneyEnabled
  if (mode === 'CARTE_VISA') return config.cardEnabled
  if (mode === 'ESPECES') return config.cashEnabled
  return false
}

function Row({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-3">
      <span className="min-w-0 break-words text-gray-500">{label}</span>
      <span className={cn('min-w-0 max-w-full break-words font-semibold sm:text-right', highlight ? 'font-mono text-[#1A6B1A] text-base' : 'text-gray-800')}>{value}</span>
    </div>
  )
}
