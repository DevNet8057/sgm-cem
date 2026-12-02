import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  computeDashboardStatsMock,
  settingsFindUniqueMock,
  launchMock,
  newPageMock,
  setContentMock,
  pagePdfMock,
  pageCloseMock,
  browserCloseMock,
} = vi.hoisted(() => ({
  computeDashboardStatsMock: vi.fn(),
  settingsFindUniqueMock: vi.fn(),
  launchMock: vi.fn(),
  newPageMock: vi.fn(),
  setContentMock: vi.fn(),
  pagePdfMock: vi.fn(),
  pageCloseMock: vi.fn(),
  browserCloseMock: vi.fn(),
}))

vi.mock('@prisma/client', () => ({
  PrismaClient: vi.fn(() => ({ systemSettings: { findUnique: settingsFindUniqueMock } })),
}))

vi.mock('../src/routes/stats', () => ({ computeDashboardStats: computeDashboardStatsMock }))

vi.mock('puppeteer', () => ({
  default: { launch: launchMock },
}))

import { generateFinancialReportHtml, generateFinancialReportPdf } from '../src/services/financial-report'

const pdf = Buffer.from('%PDF-1.4\nRapport de test\n%%EOF')

const stats = {
  year: 2026,
  contributionRates: [{ rate: 60, code: 'COL-2026-01', title: 'Construction', total: 5000 }],
  modePaiementStats: [{ modePaiement: 'ESPECES', share: 100, total: 5000 }],
  topContributors: [{ fullName: 'Membre Test', count: 1, total: 5000 }],
  totalMembres: 1,
  totalCollectedYear: 5000,
  totalCollectedMonth: 5000,
  totalConfirmedContributions: 17,
  globalConfirmationRate: 100,
  mostUsedPaymentMode: { modePaiement: 'ESPECES' },
  topContributor: { fullName: 'Membre Test', total: 5000 },
  litiges: 0,
}

function prepareBrowser() {
  setContentMock.mockResolvedValue(undefined)
  pagePdfMock.mockResolvedValue(pdf)
  pageCloseMock.mockResolvedValue(undefined)
  browserCloseMock.mockResolvedValue(undefined)
  newPageMock.mockResolvedValue({ setContent: setContentMock, pdf: pagePdfMock, close: pageCloseMock })
  launchMock.mockResolvedValue({ newPage: newPageMock, close: browserCloseMock })
}

describe('génération du rapport financier PDF', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    computeDashboardStatsMock.mockResolvedValue(stats)
    settingsFindUniqueMock.mockResolvedValue({ communityName: 'CEM Melen', communityVerse: 'Unité' })
    prepareBrowser()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('génère un PDF offline et ferme la page et le navigateur', async () => {
    const html = await generateFinancialReportHtml(2026)
    expect(html).not.toMatch(/(?:href|src)=["']https?:\/\//i)
    expect(html).not.toMatch(/@import\s+url\s*\(/i)
    expect(html).toContain('<span>Contributions confirmées</span><strong>17</strong>')
    expect(html).not.toContain('Collecte du mois')
    expect(html).toContain('Pourcentages calculés sur le nombre de contributions confirmées')

    const result = await generateFinancialReportPdf(2026)

    expect(result).toEqual(pdf)
    expect(setContentMock).toHaveBeenCalledWith(html, {
      waitUntil: 'domcontentloaded',
      timeout: 15_000,
    })
    expect(pagePdfMock).toHaveBeenCalledWith(expect.objectContaining({ format: 'A4', printBackground: true, timeout: 20_000 }))
    expect(pageCloseMock).toHaveBeenCalledOnce()
    expect(browserCloseMock).toHaveBeenCalledOnce()
  })

  it('ferme Chromium et préserve le rejet du chargement HTML', async () => {
    const error = new Error('échec setContent')
    setContentMock.mockRejectedValueOnce(error)

    await expect(generateFinancialReportPdf(2026)).rejects.toBe(error)

    expect(pagePdfMock).not.toHaveBeenCalled()
    expect(pageCloseMock).toHaveBeenCalledOnce()
    expect(browserCloseMock).toHaveBeenCalledOnce()
  })

  it('ferme Chromium lorsque la création du PDF échoue', async () => {
    const error = new Error('échec PDF')
    pagePdfMock.mockRejectedValueOnce(error)

    await expect(generateFinancialReportPdf(2026)).rejects.toBe(error)

    expect(pageCloseMock).toHaveBeenCalledOnce()
    expect(browserCloseMock).toHaveBeenCalledOnce()
  })

  it('refuse un second rendu pendant que le premier Chromium est actif', async () => {
    let finishSetContent!: () => void
    setContentMock.mockImplementationOnce(() => new Promise<void>(resolve => { finishSetContent = resolve }))

    const firstRender = generateFinancialReportPdf(2026)
    await vi.waitFor(() => expect(setContentMock).toHaveBeenCalledOnce())

    await expect(generateFinancialReportPdf(2026)).rejects.toMatchObject({
      code: 'PDF_RENDER_BUSY',
      statusCode: 503,
    })
    expect(launchMock).toHaveBeenCalledOnce()

    finishSetContent()
    await expect(firstRender).resolves.toEqual(pdf)
    expect(pageCloseMock).toHaveBeenCalledOnce()
    expect(browserCloseMock).toHaveBeenCalledOnce()
  })
})
