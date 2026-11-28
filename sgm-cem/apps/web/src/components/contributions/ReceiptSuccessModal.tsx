'use client'
import { useEffect, useRef, useState } from 'react'
import { Button as AntButton } from 'antd'
import { CheckCircle2, FileText, Download, Share2 } from 'lucide-react'
import api from '@/lib/api'
import { formatAmount } from '@/lib/utils'
import { Modal } from '@/components/ui/Modal'

interface ReceiptSuccessContentProps {
  contributionId: string
  initialReceiptUrl?: string | null
  memberName?: string
  amount?: number
  rubriqueLabel?: string
}

/**
 * Confirmation de paiement + présentation du reçu (jamais envoyé automatiquement).
 * Le PDF Puppeteer n'est pas toujours prêt immédiatement après confirmation : on
 * interroge /payments/status en retry court, comme dans PaymentStepper. Les actions
 * (Afficher/Télécharger/Partager) restent utilisables dès le départ via la route de
 * secours /contributions/:id/receipt — jamais de bouton désactivé qui bloquerait
 * l'utilisateur pendant la finalisation.
 */
export function ReceiptSuccessContent({
  contributionId,
  initialReceiptUrl = null,
  memberName,
  amount,
  rubriqueLabel,
}: ReceiptSuccessContentProps) {
  const [receiptUrl, setReceiptUrl] = useState<string | null>(initialReceiptUrl)
  const [receiptTimedOut, setReceiptTimedOut] = useState(false)
  const [receiptAttempt, setReceiptAttempt] = useState(0)
  const [activeAction, setActiveAction] = useState<'open' | 'download' | 'share' | null>(null)
  const [actionError, setActionError] = useState('')
  const [shareHint, setShareHint] = useState('')
  const objectUrls = useRef(new Set<string>())
  const receiptFiles = useRef(new Map<string, File>())

  function createObjectUrl(blob: Blob) {
    const url = URL.createObjectURL(blob)
    objectUrls.current.add(url)
    window.setTimeout(() => {
      URL.revokeObjectURL(url)
      objectUrls.current.delete(url)
    }, 120_000)
    return url
  }

  async function fetchReceiptPdf() {
    const response = await api.get(`/contributions/${contributionId}/receipt?download=1`, {
      responseType: 'blob',
      timeout: 30_000,
    })
    const contentType = String(response.headers?.['content-type'] ?? response.data?.type ?? '')
    if (!contentType.toLowerCase().includes('application/pdf')) {
      throw new Error('Le reçu PDF n’est pas encore disponible. Vérifiez que le paiement est confirmé, puis réessayez.')
    }
    const blob = response.data as Blob
    if (blob.size === 0) {
      throw new Error('Le reçu PDF est vide. Réessayez dans quelques instants.')
    }
    return new File([blob], `Recu-CEM-${contributionId.slice(0, 8).toUpperCase()}.pdf`, {
      type: 'application/pdf',
    })
  }

  async function getReceiptFile() {
    const cached = receiptFiles.current.get(contributionId)
    if (cached) return cached
    try {
      const file = await fetchReceiptPdf()
      receiptFiles.current.set(contributionId, file)
      return file
    } catch (error) {
      const status = (error as { response?: { status?: number } })?.response?.status
      if (status === 401) throw new Error('Votre session a expiré. Reconnectez-vous, puis réessayez.')
      if (status === 403) throw new Error('Ce compte ne peut pas accéder à ce reçu.')
      if (status === 400) throw new Error('Le reçu sera disponible après confirmation du paiement.')
      if (error instanceof Error && error.message.startsWith('Le reçu PDF')) throw error
      throw new Error('Impossible de récupérer le reçu PDF. Vérifiez votre connexion, puis réessayez.')
    }
  }

  useEffect(() => () => {
    objectUrls.current.forEach(url => URL.revokeObjectURL(url))
    objectUrls.current.clear()
  }, [])

  useEffect(() => {
    setReceiptUrl(initialReceiptUrl)
    setReceiptTimedOut(false)
    setActionError('')
    setShareHint('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contributionId])

  useEffect(() => {
    if (receiptUrl || !contributionId) return
    setReceiptTimedOut(false)
    let tries = 0
    const iv = setInterval(async () => {
      tries += 1
      try {
        const r = await api.get(`/payments/status/${contributionId}`)
        const url = (r.data.data.receiptUrl ?? null) as string | null
        if (url) {
          setReceiptUrl(url)
          clearInterval(iv)
          return
        }
      } catch { /* réessai au prochain tick */ }
      if (tries >= 10) {
        clearInterval(iv)
        setReceiptTimedOut(true)
      }
    }, 1500)
    return () => clearInterval(iv)
  }, [receiptUrl, contributionId, receiptAttempt])

  useEffect(() => {
    if (!receiptUrl || receiptFiles.current.has(contributionId)) return
    getReceiptFile().catch(() => {
      // Les boutons afficheront une erreur lisible si le reçu échoue à nouveau.
    })
    // Le reçu est préchargé lorsqu'il est signalé prêt afin que le partage mobile
    // puisse être ouvert dans le même geste que le second appui.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receiptUrl, contributionId])

  const hasSummary = memberName != null || rubriqueLabel != null || amount != null

  async function handleOpenReceipt() {
    setActionError('')
    setShareHint('')
    // Ouvrir une fenêtre dans le geste utilisateur évite son blocage après le fetch.
    const tab = window.open('about:blank', '_blank')
    if (!tab) {
      setActionError('Autorisez les fenêtres contextuelles pour afficher le reçu PDF.')
      return
    }
    tab.opener = null
    setActiveAction('open')
    try {
      const file = await getReceiptFile()
      tab.location.replace(createObjectUrl(file))
    } catch (error) {
      tab.close()
      setActionError(error instanceof Error ? error.message : 'Impossible de récupérer le reçu PDF. Réessayez.')
    } finally {
      setActiveAction(null)
    }
  }

  async function handleDownloadReceipt() {
    setActionError('')
    setShareHint('')
    setActiveAction('download')
    try {
      const file = await getReceiptFile()
      const url = createObjectUrl(file)
      const link = document.createElement('a')
      link.href = url
      link.download = file.name
      link.click()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Impossible de télécharger le reçu PDF. Réessayez.')
    } finally {
      setActiveAction(null)
    }
  }

  async function handleShareReceipt() {
    setActionError('')
    setShareHint('')
    const cachedFile = receiptFiles.current.get(contributionId)
    if (!cachedFile) {
      setActiveAction('share')
      try {
        await getReceiptFile()
        setShareHint('Le PDF est prêt. Touchez de nouveau « Partager le PDF » pour ouvrir le partage.')
      } catch (error) {
        setActionError(error instanceof Error ? error.message : 'Impossible de récupérer le reçu PDF. Réessayez.')
      } finally {
        setActiveAction(null)
      }
      return
    }

    try {
      if (!navigator.share || !navigator.canShare?.({ files: [cachedFile] })) {
        setShareHint('Le partage de fichier PDF n’est pas disponible dans ce navigateur. Téléchargez le reçu, puis joignez-le dans l’application de votre choix.')
        return
      }
      await navigator.share({ title: 'Reçu de contribution — CEM Melen', files: [cachedFile] })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      setActionError('Le partage du reçu a échoué. Téléchargez le PDF puis joignez-le dans l’application de votre choix.')
    }
  }

  const statusLabel = receiptUrl
    ? 'Reçu prêt'
    : receiptTimedOut
      ? 'Le reçu met plus de temps que prévu à se générer.'
      : 'Finalisation du reçu…'

  return (
    <div className="py-2 text-center space-y-4">
      <div className="w-16 h-16 rounded-full bg-[#E8F5E8] flex items-center justify-center mx-auto">
        <CheckCircle2 size={32} className="text-[#1A6B1A]" />
      </div>
      <div>
        <h3 className="font-display font-semibold text-white text-xl mb-1">Paiement confirmé !</h3>
        <p className="text-sm text-[#94A3B8]">La contribution est bien enregistrée.</p>
        <p aria-live="polite" className="text-xs text-[#94A3B8] mt-1 flex items-center justify-center gap-1.5">
          {statusLabel}
          {receiptTimedOut && (
            <button
              type="button"
              onClick={() => { setReceiptTimedOut(false); setReceiptAttempt(a => a + 1) }}
              className="min-h-11 text-[#F5C400] hover:underline font-semibold"
            >
              Réessayer
            </button>
          )}
        </p>
      </div>

      {hasSummary && (
        <div className="rounded-[12px] bg-[#0F172A]/40 border border-white/10 px-4 py-3 text-left space-y-1.5">
          {memberName != null && (
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#94A3B8]">Membre</span>
              <span className="text-white font-medium">{memberName}</span>
            </div>
          )}
          {rubriqueLabel != null && (
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#94A3B8]">Rubrique</span>
              <span className="text-white font-medium">{rubriqueLabel}</span>
            </div>
          )}
          {amount != null && (
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#94A3B8]">Montant</span>
              <span className="text-white font-semibold font-mono">{formatAmount(amount)}</span>
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-center gap-2">
        <AntButton type="primary" icon={<FileText size={14} />} onClick={handleOpenReceipt} loading={activeAction === 'open'} disabled={activeAction !== null} className="min-h-11">
          Afficher / imprimer
        </AntButton>
        <AntButton icon={<Download size={14} />} onClick={handleDownloadReceipt} loading={activeAction === 'download'} disabled={activeAction !== null} className="min-h-11">
          Télécharger
        </AntButton>
        <AntButton
          icon={<Share2 size={14} />}
          onClick={handleShareReceipt}
          loading={activeAction === 'share'}
          disabled={activeAction !== null}
          className="min-h-11"
        >
          Partager le PDF
        </AntButton>
      </div>
      {actionError && <p role="alert" className="text-sm text-red-300">{actionError}</p>}
      {shareHint && <p role="status" className="text-sm text-[#CBD5E1]">{shareHint}</p>}
    </div>
  )
}

interface ReceiptSuccessModalProps extends ReceiptSuccessContentProps {
  open: boolean
  onClose: () => void
}

/** Variante autonome (modale complète) de ReceiptSuccessContent, pour un usage hors stepper. */
export function ReceiptSuccessModal({ open, onClose, ...content }: ReceiptSuccessModalProps) {
  return (
    <Modal open={open} onClose={onClose} title="Paiement confirmé" size="sm">
      <div className="rounded-[16px] bg-[#0F172A] p-4">
        <ReceiptSuccessContent {...content} />
      </div>
    </Modal>
  )
}
