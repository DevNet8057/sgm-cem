// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReceiptSuccessContent } from './ReceiptSuccessModal'

const { get } = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/api', () => ({ default: { get } }))
vi.mock('antd', () => ({
  Button: ({ children, onClick, disabled }: { children: React.ReactNode; onClick?: () => void; disabled?: boolean }) => (
    <button onClick={onClick} disabled={disabled}>{children}</button>
  ),
}))

const ACTION_LABELS = ['Afficher / imprimer', 'Télécharger', 'Partager le PDF']

describe('ReceiptSuccessContent', () => {
  it('rend immédiatement le succès et les actions pendant la finalisation du reçu', () => {
    const html = renderToStaticMarkup(
      <ReceiptSuccessContent contributionId="contribution-sans-recu" />
    )

    expect(html).toContain('Paiement confirmé !')
    expect(html).toContain('La contribution est bien enregistrée.')
    expect(html).toContain('Finalisation du reçu…')
    ACTION_LABELS.forEach(label => expect(html).toContain(label))
    expect(html).toContain('aria-live="polite"')
    expect(html).not.toMatch(/<button[^>]*\sdisabled(?:=| |>)/)
  })

  it('rend le reçu prêt, les actions et le résumé de la contribution', () => {
    const html = renderToStaticMarkup(
      <ReceiptSuccessContent
        contributionId="contribution-avec-recu"
        initialReceiptUrl="/recus/contribution-avec-recu.pdf"
        memberName="Marie Ngo"
        rubriqueLabel="Offrande spéciale"
        amount={12500}
      />
    )

    expect(html).toContain('Reçu prêt')
    ACTION_LABELS.forEach(label => expect(html).toContain(label))
    expect(html).toContain('Membre')
    expect(html).toContain('Marie Ngo')
    expect(html).toContain('Rubrique')
    expect(html).toContain('Offrande spéciale')
    expect(html).toContain('Montant')
    expect(html).toMatch(/12(?: |&#x202f;| )500(?: |&#xa0;| )FCFA/)
    expect(html).toContain('aria-live="polite"')
  })

  it('expose un intitulé principal français avec une zone de statut accessible', () => {
    const html = renderToStaticMarkup(
      <ReceiptSuccessContent contributionId="contribution-semantique" />
    )

    expect(html).toMatch(
      /<h3[^>]*>\s*Paiement confirmé !\s*<\/h3>/
    )
    expect(html).toContain('aria-live="polite"')
  })

  it('n’expose aucun lien public vers le reçu ni de partage WhatsApp automatique', () => {
    const html = renderToStaticMarkup(
      <ReceiptSuccessContent
        contributionId="contribution-privee"
        initialReceiptUrl="/recus/contribution-privee.pdf"
      />
    )

    expect(html).not.toContain('wa.me')
    expect(html).not.toMatch(/<a\b[^>]*href=/)
    expect(html).toContain('Partager le PDF')
  })
})

describe('ReceiptSuccessContent — actions PDF', () => {
  const contributionId = '12345678-contribution'
  const pdfPath = `/contributions/${contributionId}/receipt?download=1`
  const share = vi.fn()
  const canShare = vi.fn()
  const createObjectURL = vi.fn()
  const revokeObjectURL = vi.fn()
  const initialCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
  const initialRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')

  function pdfResponse(blob = new Blob(['%PDF-1.7 reçu'], { type: 'application/pdf' })) {
    return { data: blob, headers: { 'content-type': blob.type } }
  }

  function showReceipt(ready = false) {
    return render(<ReceiptSuccessContent contributionId={contributionId} initialReceiptUrl={ready ? '/recus/prive.pdf' : undefined} />)
  }

  async function prepareReceipt() {
    fireEvent.click(screen.getByRole('button', { name: 'Partager le PDF' }))
    await screen.findByText(/Le PDF est prêt. Touchez de nouveau/)
  }

  beforeEach(() => {
    get.mockReset().mockResolvedValue(pdfResponse())
    share.mockReset().mockResolvedValue(undefined)
    canShare.mockReset().mockReturnValue(true)
    createObjectURL.mockReset().mockReturnValue('blob:recu-test')
    revokeObjectURL.mockReset()
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { share, canShare }))
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL })
    vi.spyOn(window, 'open').mockReturnValue(null)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    if (initialCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', initialCreateObjectURL)
    else Reflect.deleteProperty(URL, 'createObjectURL')
    if (initialRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', initialRevokeObjectURL)
    else Reflect.deleteProperty(URL, 'revokeObjectURL')
  })

  it('partage le fichier PDF préchargé sans exposer de lien protégé', async () => {
    showReceipt(true)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    fireEvent.click(screen.getByRole('button', { name: 'Partager le PDF' }))
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    const payload = share.mock.calls[0][0]
    expect(payload.files[0]).toBeInstanceOf(File)
    expect(payload.files[0].name).toBe('Recu-CEM-12345678.pdf')
    expect(payload.files[0].type).toBe('application/pdf')
    expect(payload).not.toHaveProperty('url')
    expect(get).toHaveBeenCalledWith(pdfPath, { responseType: 'blob', timeout: 30_000 })
  })

  it('prépare le PDF au premier appui et partage au second sans le recharger', async () => {
    showReceipt()
    await prepareReceipt()
    expect(share).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Partager le PDF' }))
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('respecte une annulation du partage sans erreur ni ouverture de fenêtre', async () => {
    share.mockRejectedValue(new DOMException('Annulé', 'AbortError'))
    showReceipt()
    await prepareReceipt()
    fireEvent.click(screen.getByRole('button', { name: 'Partager le PDF' }))
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(window.open).not.toHaveBeenCalled()
    expect(document.querySelector('a[href*="wa.me"]')).toBeNull()
  })

  it('explique comment joindre le PDF si le partage de fichiers est indisponible', async () => {
    canShare.mockReturnValue(false)
    showReceipt()
    await prepareReceipt()
    fireEvent.click(screen.getByRole('button', { name: 'Partager le PDF' }))
    expect(await screen.findByText(/Téléchargez le reçu, puis joignez-le/)).toBeTruthy()
    expect(share).not.toHaveBeenCalled()
  })

  it('télécharge un blob nommé et libère son URL au démontage', async () => {
    const clicked: Array<{ href: string; download: string }> = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, download: this.download })
    })
    const view = showReceipt()
    fireEvent.click(screen.getByRole('button', { name: 'Télécharger' }))
    await waitFor(() => expect(clicked).toEqual([{ href: 'blob:recu-test', download: 'Recu-CEM-12345678.pdf' }]))
    expect(get).toHaveBeenCalledWith(pdfPath, { responseType: 'blob', timeout: 30_000 })
    view.unmount()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:recu-test')
  })

  it('ouvre la fenêtre pendant le clic puis y affiche le PDF récupéré', async () => {
    let resolvePdf: ((value: ReturnType<typeof pdfResponse>) => void) | undefined
    get.mockImplementation(() => new Promise(resolve => { resolvePdf = resolve }))
    const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() }
    vi.mocked(window.open).mockReturnValue(tab as unknown as Window)
    showReceipt()
    fireEvent.click(screen.getByRole('button', { name: 'Afficher / imprimer' }))
    expect(window.open).toHaveBeenCalledWith('about:blank', '_blank')
    expect(tab.opener).toBeNull()
    expect(tab.location.replace).not.toHaveBeenCalled()
    await act(async () => { resolvePdf?.(pdfResponse()) })
    expect(tab.location.replace).toHaveBeenCalledWith('blob:recu-test')
  })

  it('referme la fenêtre si le PDF ne peut pas être récupéré', async () => {
    get.mockRejectedValue(new Error('Réseau indisponible'))
    const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() }
    vi.mocked(window.open).mockReturnValue(tab as unknown as Window)
    showReceipt()
    fireEvent.click(screen.getByRole('button', { name: 'Afficher / imprimer' }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Impossible de récupérer le reçu PDF. Vérifiez votre connexion, puis réessayez.')
    expect(tab.close).toHaveBeenCalledOnce()
    expect(tab.location.replace).not.toHaveBeenCalled()
  })

  it.each([
    [401, 'Votre session a expiré. Reconnectez-vous, puis réessayez.'],
    [403, 'Ce compte ne peut pas accéder à ce reçu.'],
    [400, 'Le reçu sera disponible après confirmation du paiement.'],
  ])('affiche une erreur lisible pour HTTP %s, même avec une réponse JSON blob', async (status, message) => {
    get.mockRejectedValue({ response: { status, data: new Blob(['{"success":false}'], { type: 'application/json' }) } })
    showReceipt()
    fireEvent.click(screen.getByRole('button', { name: 'Partager le PDF' }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', message)
    expect(share).not.toHaveBeenCalled()
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it.each([
    [new Blob([], { type: 'application/pdf' }), /Le reçu PDF est vide/],
    [new Blob(['erreur'], { type: 'application/json' }), /Le reçu PDF n’est pas encore disponible/],
  ])('refuse un PDF vide ou une réponse non PDF', async (blob, message) => {
    get.mockResolvedValue(pdfResponse(blob))
    showReceipt()
    fireEvent.click(screen.getByRole('button', { name: 'Partager le PDF' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(message)
    expect(share).not.toHaveBeenCalled()
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('signale le blocage de fenêtre avant de demander le PDF', async () => {
    showReceipt()
    fireEvent.click(screen.getByRole('button', { name: 'Afficher / imprimer' }))
    expect(await screen.findByText(/Autorisez les fenêtres contextuelles/)).toBeTruthy()
    expect(get).not.toHaveBeenCalled()
  })
})
