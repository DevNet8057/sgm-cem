import 'express-async-errors'
import express from 'express'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { state, prisma, prismaTx, audit, generateReceiptPDF } = vi.hoisted(() => {
  const state: {
    role: string
    userId: string
    contribution: Record<string, unknown>
    validations: Record<string, unknown>[]
    updateCount: number
  } = {
    role: 'COLLECTEUR',
    userId: 'collector-test',
    contribution: {},
    validations: [],
    updateCount: 1,
  }

  const prismaTx = {
    contribution: {
      findUnique: vi.fn(async () => state.contribution),
      updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (state.updateCount === 1) state.contribution = { ...state.contribution, ...data }
        return { count: state.updateCount }
      }),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue(undefined),
    },
  }

  const prisma = {
    contribution: {
      findMany: vi.fn(async () => state.validations),
      findUnique: vi.fn(async () => state.contribution),
    },
    $transaction: vi.fn(async (callback: (tx: typeof prismaTx) => unknown) => callback(prismaTx)),
  }

  return {
    state,
    prisma,
    prismaTx,
    audit: vi.fn().mockResolvedValue(undefined),
    generateReceiptPDF: vi.fn(async () => '/receipts/contribution-test.pdf'),
  }
})

vi.mock('@prisma/client', () => ({
  PrismaClient: class {
    constructor() {
      Object.assign(this, prisma)
    }
  },
}))

vi.mock('../src/middleware/auth', () => ({
  authenticate: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    const [role, userId] = String(req.header('x-test-user') ?? 'COLLECTEUR:collector-test').split(':')
    req.user = { userId, role, email: `${userId}@example.test` } as never
    next()
  },
}))

vi.mock('../src/services/receipt', () => ({ generateReceiptPDF }))
vi.mock('../src/services/audit.service', () => ({ audit }))
vi.mock('../src/services/storage', () => ({ getFileStream: vi.fn() }))
vi.mock('../src/services/config.service', () => ({ getConfig: vi.fn() }))
vi.mock('../src/services/notification', () => ({ notifyCollecteurNewContribution: vi.fn(), alertTresoriers: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../src/services/payment', () => ({
  getYeliiStatus: vi.fn(),
  requestYelii: vi.fn(),
}))

const mockedModules = [
  '@prisma/client',
  '../src/middleware/auth',
  '../src/services/receipt',
  '../src/services/audit.service',
  '../src/services/storage',
  '../src/services/config.service',
  '../src/services/notification',
  '../src/services/payment',
]

let app: express.Express

beforeAll(async () => {
  vi.resetModules()
  const [{ contributionsRouter }, { errorHandler }] = await Promise.all([
    import('../src/routes/contributions'),
    import('../src/middleware/errorHandler'),
  ])
  app = express()
  app.use(express.json())
  app.use('/api/contributions', contributionsRouter)
  app.use(errorHandler)
})

afterAll(() => {
  for (const moduleId of mockedModules) vi.doUnmock(moduleId)
  vi.resetModules()
})

function pendingContribution(modePaiement = 'ESPECES', collecteurId = 'collector-test') {
  return {
    id: 'contribution-test',
    membreId: 'member-test',
    rubriqueId: 'rubrique-test',
    collecteurId,
    montant: 100,
    modePaiement,
    statut: 'EN_ATTENTE_CONFIRMATION',
    paymentStatus: 'PROCESSING',
    localisationFonds: 'CHEZ_COLLECTEUR',
    externalTransactionId: modePaiement === 'ESPECES' ? null : 'provider-transaction-test',
    momoTransactionId: null,
    membre: { user: { fullName: 'Membre Test' } },
    rubrique: { title: 'Contribution test', code: 'COL-TEST' },
    collecteur: { fullName: 'Collecteur Test' },
  }
}

function disputedContribution(modePaiement = 'ESPECES', overrides: Record<string, unknown> = {}) {
  return {
    ...pendingContribution(modePaiement),
    statut: 'LITIGE',
    litigeMotif: 'Le montant doit être vérifié.',
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  state.role = 'COLLECTEUR'
  state.userId = 'collector-test'
  state.contribution = pendingContribution()
  state.validations = []
  state.updateCount = 1
  generateReceiptPDF.mockResolvedValue('/receipts/contribution-test.pdf')
})

describe('Contributions API — validations manuelles', () => {
  it.each(['ORANGE_MONEY', 'MTN_MOMO', 'YELII', 'CARTE_VISA'])(
    'refuse de confirmer manuellement un paiement %s sans effet secondaire',
    async modePaiement => {
      state.contribution = pendingContribution(modePaiement)

      const response = await request(app)
        .patch('/api/contributions/contribution-test/confirm')
        .set('x-test-user', 'ADMIN:admin-test')

      expect(response.status).toBe(403)
      expect(response.body.success).toBe(false)
      expect(prisma.$transaction).not.toHaveBeenCalled()
      expect(prismaTx.contribution.updateMany).not.toHaveBeenCalled()
      expect(audit).not.toHaveBeenCalled()
      expect(generateReceiptPDF).not.toHaveBeenCalled()
    }
  )

  it('confirme une remise en espèces du collecteur et produit audit et reçu une seule fois', async () => {
    const response = await request(app)
      .patch('/api/contributions/contribution-test/confirm')
      .set('x-test-user', 'COLLECTEUR:collector-test')

    expect(response.status, JSON.stringify(response.body)).toBe(200)
    expect(response.body.success).toBe(true)
    expect(response.body.data.statut).toBe('CONFIRME')
    expect(prisma.$transaction).toHaveBeenCalledOnce()
    expect(prismaTx.contribution.updateMany).toHaveBeenCalledOnce()
    expect(audit).toHaveBeenCalledOnce()
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'CONFIRM',
      entityType: 'Contribution',
      entityId: 'contribution-test',
    }), { client: prismaTx, strict: true })
    expect(generateReceiptPDF).toHaveBeenCalledOnce()
  })

  it('refuse au collecteur la confirmation de la remise d’un autre collecteur', async () => {
    state.contribution = pendingContribution('ESPECES', 'collector-other')

    const response = await request(app)
      .patch('/api/contributions/contribution-test/confirm')
      .set('x-test-user', 'COLLECTEUR:collector-test')

    expect(response.status).toBe(404)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prismaTx.contribution.updateMany).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
    expect(generateReceiptPDF).not.toHaveBeenCalled()
  })

  it('ne crée ni audit ni reçu si une transition concurrente a déjà gagné', async () => {
    state.updateCount = 0

    const response = await request(app)
      .patch('/api/contributions/contribution-test/confirm')
      .set('x-test-user', 'COLLECTEUR:collector-test')

    expect(response.status).toBe(409)
    expect(prisma.$transaction).toHaveBeenCalledOnce()
    expect(prismaTx.contribution.updateMany).toHaveBeenCalledOnce()
    expect(audit).not.toHaveBeenCalled()
    expect(generateReceiptPDF).not.toHaveBeenCalled()
  })

  it('renvoie les permissions calculées côté API et limite les lignes au collecteur connecté', async () => {
    state.validations = [
      pendingContribution('ESPECES'),
      pendingContribution('ORANGE_MONEY'),
    ]

    const response = await request(app)
      .get('/api/contributions/validations')
      .set('x-test-user', 'COLLECTEUR:collector-test')

    expect(response.status).toBe(200)
    expect(prisma.contribution.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        statut: 'EN_ATTENTE_CONFIRMATION',
        collecteurId: 'collector-test',
      },
    }))
    expect(response.body.data[0].actions.canConfirm).toBe(true)
    expect(response.body.data[1].actions.canConfirm).toBe(false)
  })

  it('restreint la cible d’une notification au collecteur connecté', async () => {
    const response = await request(app)
      .get('/api/contributions/validations?id=cible-notification')
      .set('x-test-user', 'COLLECTEUR:collector-test')

    expect(response.status).toBe(200)
    expect(prisma.contribution.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'cible-notification', statut: 'EN_ATTENTE_CONFIRMATION', collecteurId: 'collector-test' },
    }))
  })

  it('ne propose le litige que selon le statut confirmé côté fournisseur', async () => {
    state.validations = [
      pendingContribution('ORANGE_MONEY'),
      {
        ...pendingContribution('ORANGE_MONEY'),
        id: 'contribution-orange-success',
        paymentStatus: 'SUCCESS',
        localisationFonds: 'CHEZ_COLLECTEUR',
        externalTransactionId: 'provider-success-test',
      },
    ]

    const response = await request(app)
      .get('/api/contributions/validations')
      .set('x-test-user', 'RESPONSABLE:responsable-test')

    expect(response.status).toBe(200)
    expect(response.body.data[0].actions.canDispute).toBe(false)
    expect(response.body.data[1].actions.canDispute).toBe(true)
  })

  it('refuse au collecteur de signaler un litige', async () => {
    const response = await request(app)
      .patch('/api/contributions/contribution-test/litige')
      .set('x-test-user', 'COLLECTEUR:collector-test')
      .send({ motif: 'Montant à vérifier' })

    expect(response.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prismaTx.contribution.updateMany).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
  })

  it('refuse au responsable de mettre en litige un Mobile Money encore en traitement', async () => {
    state.contribution = pendingContribution('ORANGE_MONEY')

    const response = await request(app)
      .patch('/api/contributions/contribution-test/litige')
      .set('x-test-user', 'RESPONSABLE:responsable-test')
      .send({ motif: 'Le paiement attend toujours le prestataire.' })

    expect(response.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prismaTx.contribution.updateMany).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
  })

  it('autorise un responsable à signaler un litige et audite dans la transaction', async () => {
    const response = await request(app)
      .patch('/api/contributions/contribution-test/litige')
      .set('x-test-user', 'RESPONSABLE:responsable-test')
      .send({ motif: 'Le montant remis doit être vérifié.' })

    expect(response.status, JSON.stringify(response.body)).toBe(200)
    expect(response.body.data.statut).toBe('LITIGE')
    expect(prisma.$transaction).toHaveBeenCalledOnce()
    expect(prismaTx.contribution.updateMany).toHaveBeenCalledOnce()
    expect(audit).toHaveBeenCalledOnce()
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'REJECT',
      entityType: 'Contribution',
      entityId: 'contribution-test',
    }), { client: prismaTx, strict: true })
    expect(prismaTx.contribution.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        transferId: null,
        bankDepositId: null,
        localisationFonds: { in: ['CHEZ_COLLECTEUR', 'EN_TRANSIT'] },
      }),
    }))
  })

  it.each([
    ['transférée', { transferId: 'transfer-test' }],
    ['déposée à la banque', { bankDepositId: 'deposit-test' }],
    ['dans un compte bancaire', { localisationFonds: 'EN_BANQUE' }],
    ['déjà annulée', { statut: 'ANNULE' }],
  ])('refuse de mettre en litige une contribution %s', async (_label, overrides) => {
    state.contribution = { ...pendingContribution(), ...overrides }

    const response = await request(app)
      .patch('/api/contributions/contribution-test/litige')
      .set('x-test-user', 'ADMIN:admin-test')
      .send({ motif: 'Le montant remis doit être vérifié.' })

    expect(response.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prismaTx.contribution.updateMany).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
  })

  it.each([
    [
      'mobile money en traitement avec référence',
      disputedContribution('ORANGE_MONEY', { paymentStatus: 'PROCESSING', externalTransactionId: 'provider-tx' }),
    ],
    [
      'mobile money réussi sans référence',
      disputedContribution('ORANGE_MONEY', { paymentStatus: 'SUCCESS', externalTransactionId: null }),
    ],
  ])('refuse la résolution CONFIRME pour un paiement %s sans effets', async (_label, contribution) => {
    state.contribution = contribution

    const response = await request(app)
      .patch('/api/contributions/contribution-test/resolve-litige')
      .set('x-test-user', 'RESPONSABLE:responsable-test')
      .send({ resolution: 'CONFIRME' })

    expect(response.status).toBe(409)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prismaTx.contribution.updateMany).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
  })

  it.each([
    [
      'SUCCESS vers ANNULE',
      disputedContribution('ORANGE_MONEY', { paymentStatus: 'SUCCESS', externalTransactionId: 'provider-tx' }),
      'ANNULE',
    ],
    [
      'FAILED vers CONFIRME',
      disputedContribution('ORANGE_MONEY', { paymentStatus: 'FAILED', externalTransactionId: 'provider-tx' }),
      'CONFIRME',
    ],
  ])('refuse une résolution numérique incohérente (%s) sans effet', async (_label, contribution, resolution) => {
    state.contribution = contribution

    const response = await request(app)
      .patch('/api/contributions/contribution-test/resolve-litige')
      .set('x-test-user', 'RESPONSABLE:responsable-test')
      .send({ resolution })

    expect(response.status).toBe(409)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prismaTx.contribution.updateMany).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
  })

  it('autorise CONFIRME pour un paiement numérique réussi avec référence fournisseur', async () => {
    state.contribution = disputedContribution('ORANGE_MONEY', {
      paymentStatus: 'SUCCESS',
      externalTransactionId: 'provider-transaction-test',
    })

    const response = await request(app)
      .patch('/api/contributions/contribution-test/resolve-litige')
      .set('x-test-user', 'RESPONSABLE:responsable-test')
      .send({ resolution: 'CONFIRME' })

    expect(response.status, JSON.stringify(response.body)).toBe(200)
    expect(response.body.data.statut).toBe('CONFIRME')
    expect(response.body.data.paymentStatus).toBe('SUCCESS')
    expect(response.body.data.externalTransactionId).toBe('provider-transaction-test')
    expect(prisma.$transaction).toHaveBeenCalledOnce()
    expect(prismaTx.contribution.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        statut: 'LITIGE',
        paymentStatus: 'SUCCESS',
        externalTransactionId: 'provider-transaction-test',
      }),
    }))
    expect(audit).toHaveBeenCalledOnce()
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'APPROVE',
      entityType: 'ContributionLitige',
    }), { client: prismaTx, strict: true })
  })

  it('conserve la résolution manuelle d’un litige espèces pour un responsable', async () => {
    state.contribution = disputedContribution('ESPECES')

    const response = await request(app)
      .patch('/api/contributions/contribution-test/resolve-litige')
      .set('x-test-user', 'RESPONSABLE:responsable-test')
      .send({ resolution: 'CONFIRME' })

    expect(response.status, JSON.stringify(response.body)).toBe(200)
    expect(response.body.data.statut).toBe('CONFIRME')
    expect(prisma.$transaction).toHaveBeenCalledOnce()
    expect(audit).toHaveBeenCalledOnce()
  })

  it('autorise ANNULE pour un paiement numérique échoué avec référence fournisseur', async () => {
    state.contribution = disputedContribution('ORANGE_MONEY', {
      paymentStatus: 'FAILED',
      externalTransactionId: 'provider-transaction-test',
    })

    const response = await request(app)
      .patch('/api/contributions/contribution-test/resolve-litige')
      .set('x-test-user', 'RESPONSABLE:responsable-test')
      .send({ resolution: 'ANNULE' })

    expect(response.status, JSON.stringify(response.body)).toBe(200)
    expect(response.body.data.statut).toBe('ANNULE')
    expect(response.body.data.paymentStatus).toBe('FAILED')
    expect(prisma.$transaction).toHaveBeenCalledOnce()
    expect(prismaTx.contribution.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        statut: 'LITIGE',
        paymentStatus: 'FAILED',
        externalTransactionId: 'provider-transaction-test',
      }),
    }))
    expect(audit).toHaveBeenCalledOnce()
  })
})
