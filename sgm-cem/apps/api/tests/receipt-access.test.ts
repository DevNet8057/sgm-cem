// Contrôle d'accès au reçu sur le routeur réel, sans base ni service de paiement.
import 'express-async-errors'
import express from 'express'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { findContributionMock, generatePdfMock, persistReceiptMock, getFileStreamMock } = vi.hoisted(() => ({
  findContributionMock: vi.fn(),
  generatePdfMock: vi.fn(),
  persistReceiptMock: vi.fn(),
  getFileStreamMock: vi.fn(),
}))

vi.mock('@prisma/client', () => ({
  PrismaClient: vi.fn(() => ({ contribution: { findUnique: findContributionMock } })),
}))

vi.mock('../src/middleware/auth', () => ({
  authenticate: (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const role = req.header('x-test-role')
    if (!role) {
      res.status(401).json({ success: false, error: { code: 'ACCESS_DENIED', message: 'Token manquant' } })
      return
    }
    req.user = { userId: 'test-user', role, email: 'test@example.com' }
    next()
  },
}))

vi.mock('../src/services/receipt', () => ({
  generateReceiptPdf: generatePdfMock,
  generateReceiptPDF: persistReceiptMock,
}))
vi.mock('../src/services/storage', () => ({ getFileStream: getFileStreamMock }))
vi.mock('../src/services/config.service', () => ({ getConfig: () => 'http://api.example.test' }))
vi.mock('../src/services/payment', () => ({ getYeliiStatus: vi.fn(), requestYelii: vi.fn() }))
vi.mock('../src/services/notification', () => ({ notifyCollecteurNewContribution: vi.fn() }))

let app: express.Express

const contribution = {
  id: 'receipt-test-id',
  statut: 'CONFIRME',
  receiptUrl: null,
  membreId: 'member-id',
  collecteurId: 'other-collector',
  membre: { userId: 'test-user' },
}
const pdf = Buffer.from('%PDF-1.4\nReçu de test\n%%EOF')
const receiptPath = `/api/contributions/${contribution.id}/receipt`

function expectNoReceiptAccess() {
  expect(generatePdfMock).not.toHaveBeenCalled()
  expect(persistReceiptMock).not.toHaveBeenCalled()
  expect(getFileStreamMock).not.toHaveBeenCalled()
}

describe('accès aux reçus de contribution', () => {
  beforeAll(async () => {
    // Le processus Vitest est partagé : recharge les classes d'erreur et le routeur ensemble.
    vi.resetModules()
    const { errorHandler } = await import('../src/middleware/errorHandler')
    const { contributionsRouter } = await import('../src/routes/contributions')
    app = express()
    app.use('/api/contributions', contributionsRouter)
    app.use(errorHandler)
  })

  afterAll(() => {
    vi.doUnmock('@prisma/client')
    vi.doUnmock('../src/middleware/auth')
    vi.doUnmock('../src/services/receipt')
    vi.doUnmock('../src/services/storage')
    vi.doUnmock('../src/services/config.service')
    vi.doUnmock('../src/services/payment')
    vi.doUnmock('../src/services/notification')
    vi.resetModules()
    vi.resetAllMocks()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    findContributionMock.mockResolvedValue(contribution)
    generatePdfMock.mockResolvedValue(pdf)
    persistReceiptMock.mockResolvedValue('http://api.example.test/uploads/receipt.pdf')
    getFileStreamMock.mockResolvedValue(null)
  })

  it('sert son propre reçu au membre avec les en-têtes PDF', async () => {
    const response = await request(app).get(receiptPath).set('x-test-role', 'MEMBRE')

    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toBe('application/pdf')
    expect(response.headers['content-disposition']).toBe('inline; filename="Recu-CEM-RECEIPT-.pdf"')
    expect(response.body).toEqual(pdf)
    expect(generatePdfMock).toHaveBeenCalledOnce()
    expect(generatePdfMock).toHaveBeenCalledWith(contribution.id)
    expect(persistReceiptMock).toHaveBeenCalledOnce()
    expect(persistReceiptMock).toHaveBeenCalledWith(contribution.id)
  })

  it('refuse au membre le reçu d’un autre membre', async () => {
    findContributionMock.mockResolvedValue({ ...contribution, membre: { userId: 'other-user' } })

    const response = await request(app).get(receiptPath).set('x-test-role', 'MEMBRE')

    expect(response.status).toBe(403)
    expect(response.body).toMatchObject({ success: false, error: { code: 'ACCESS_DENIED' } })
    expectNoReceiptAccess()
  })

  it('refuse au membre une contribution sans profil membre lié', async () => {
    findContributionMock.mockResolvedValue({ ...contribution, membreId: null, membre: null })

    const response = await request(app).get(receiptPath).set('x-test-role', 'MEMBRE')

    expect(response.status).toBe(403)
    expect(response.body).toMatchObject({ success: false, error: { code: 'ACCESS_DENIED' } })
    expectNoReceiptAccess()
  })

  it('sert au collecteur le reçu de sa propre collecte sans membre lié', async () => {
    findContributionMock.mockResolvedValue({
      ...contribution, collecteurId: 'test-user', membreId: null, membre: null,
    })

    const response = await request(app).get(receiptPath).set('x-test-role', 'COLLECTEUR')

    expect(response.status).toBe(200)
    expect(response.body).toEqual(pdf)
    expect(generatePdfMock).toHaveBeenCalledOnce()
    expect(generatePdfMock).toHaveBeenCalledWith(contribution.id)
  })

  it('sert au collecteur son reçu personnel collecté par un autre utilisateur', async () => {
    const response = await request(app).get(receiptPath).set('x-test-role', 'COLLECTEUR')

    expect(response.status).toBe(200)
    expect(response.body).toEqual(pdf)
    expect(generatePdfMock).toHaveBeenCalledOnce()
    expect(generatePdfMock).toHaveBeenCalledWith(contribution.id)
  })

  it('refuse au collecteur un reçu sans lien avec son compte', async () => {
    findContributionMock.mockResolvedValue({ ...contribution, membre: { userId: 'other-user' } })

    const response = await request(app).get(receiptPath).set('x-test-role', 'COLLECTEUR')

    expect(response.status).toBe(403)
    expect(response.body).toMatchObject({ success: false, error: { code: 'ACCESS_DENIED' } })
    expectNoReceiptAccess()
  })

  it.each(['RESPONSABLE', 'TRESORIER', 'ADMIN', 'DEVELOPER'])('autorise le rôle %s sans lien de propriété', async role => {
    findContributionMock.mockResolvedValue({ ...contribution, membre: { userId: 'other-user' } })

    const response = await request(app).get(receiptPath).set('x-test-role', role)

    expect(response.status).toBe(200)
    expect(response.body).toEqual(pdf)
    expect(generatePdfMock).toHaveBeenCalledOnce()
    expect(generatePdfMock).toHaveBeenCalledWith(contribution.id)
  })

  it('signale une contribution introuvable sans accéder au PDF', async () => {
    findContributionMock.mockResolvedValue(null)

    const response = await request(app).get(receiptPath).set('x-test-role', 'MEMBRE')

    expect(response.status).toBe(404)
    expect(response.body).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } })
    expectNoReceiptAccess()
  })

  it.each(['EN_ATTENTE_CONFIRMATION', 'ANNULE', 'LITIGE'])('refuse le reçu au statut %s', async statut => {
    findContributionMock.mockResolvedValue({ ...contribution, statut })

    const response = await request(app).get(receiptPath).set('x-test-role', 'MEMBRE')

    expect(response.status).toBe(400)
    expect(response.body).toMatchObject({ success: false, error: { code: 'BUSINESS_RULE' } })
    expectNoReceiptAccess()
  })

  it('force le téléchargement avec download=1', async () => {
    const response = await request(app).get(`${receiptPath}?download=1`).set('x-test-role', 'MEMBRE')

    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toBe('application/pdf')
    expect(response.headers['content-disposition']).toBe('attachment; filename="Recu-CEM-RECEIPT-.pdf"')
    expect(response.body).toEqual(pdf)
  })
})
