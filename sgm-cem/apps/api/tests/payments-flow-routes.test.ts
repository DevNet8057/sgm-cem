import 'express-async-errors'
import express from 'express'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { state, prisma, prismaTx, audit, yelii, syncStatus } = vi.hoisted(() => {
  const state = {
    role: 'COLLECTEUR',
    userId: 'collector-test',
    existingReservation: null as Record<string, unknown> | null,
    statusContribution: null as Record<string, unknown> | null,
    createdContribution: {
      id: 'contribution-created-test',
      membreId: 'member-profile-test',
      rubriqueId: 'rubrique-test',
      montant: 100,
      modePaiement: 'MTN_MOMO',
      statut: 'EN_ATTENTE_CONFIRMATION',
      paymentStatus: 'PENDING',
    } as Record<string, unknown>,
    yeliiResult: null as Record<string, unknown> | null,
  }

  const prismaTx = {
    $executeRaw: vi.fn().mockResolvedValue(undefined),
    contribution: {
      findFirst: vi.fn(async () => state.existingReservation),
      create: vi.fn(async () => state.createdContribution),
      update: vi.fn().mockResolvedValue(undefined),
    },
  }

  const prisma = {
    rubrique: {
      findUnique: vi.fn().mockResolvedValue({
        code: 'COL-TEST',
        title: 'Contribution test',
        status: 'OUVERTE',
        amountTravailleur: 100,
        amountEtudiant: 100,
        amountCouple: 100,
      }),
    },
    membre: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'member-profile-test',
        userId: 'member-test',
        isActive: true,
        profilFinancier: 'TRAVAILLEUR',
        phone: '670000001',
        adresse: 'Yaoundé',
        user: {
          firstName: 'Membre',
          lastName: 'Test',
          email: 'membre@example.test',
          phone: '670000001',
        },
      }),
      findFirst: vi.fn(async () => ({ id: 'member-profile-test' })),
    },
    contribution: {
      findFirst: vi.fn(async () => state.statusContribution),
      findUnique: vi.fn(async () => ({ membreId: 'member-profile-test' })),
      update: vi.fn().mockResolvedValue(undefined),
    },
    $transaction: vi.fn(async (callback: (tx: typeof prismaTx) => unknown) => callback(prismaTx)),
  }

  return {
    state,
    prisma,
    prismaTx,
    audit: vi.fn().mockResolvedValue(undefined),
    yelii: { initiateYeliiPayment: vi.fn(async () => state.yeliiResult), retryYeliiCallback: vi.fn() },
    syncStatus: vi.fn(async (contribution: Record<string, unknown>) => contribution),
  }
})

vi.mock('../src/lib/prisma', () => ({ getPrisma: () => prisma }))
vi.mock('../src/middleware/auth', () => ({
  authenticate: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    const [role, userId] = String(req.header('x-test-user') ?? 'COLLECTEUR:collector-test').split(':')
    req.user = { userId, role, email: `${userId}@example.test` } as never
    next()
  },
}))
vi.mock('../src/services/config.service', () => ({
  getConfigBool: () => true,
  getConfigNumber: () => 0.025,
}))
vi.mock('../src/services/yelii.service', () => ({
  initiateYeliiPayment: yelii.initiateYeliiPayment,
  retryYeliiCallback: yelii.retryYeliiCallback,
}))
vi.mock('../src/services/cinetpay.service', () => ({
  initiateCinetpayPayment: vi.fn(),
  isCinetpayConfigured: () => false,
}))
vi.mock('../src/services/receipt', () => ({ generateReceiptPDF: vi.fn() }))
vi.mock('../src/services/audit.service', () => ({ audit }))
vi.mock('../src/services/payment-status.service', () => ({
  syncYeliiContributionStatus: syncStatus,
  CONTRIBUTION_SYNC_SELECT: {
    id: true,
    statut: true,
    paymentStatus: true,
    receiptUrl: true,
  },
}))
vi.mock('../src/services/payment-batch.service', () => ({
  createPaymentBatch: vi.fn(),
  PaymentBatchError: class PaymentBatchError extends Error {},
}))
vi.mock('../src/services/notification', () => ({ notifyCollecteurNewContribution: vi.fn() }))

const mockedModules = [
  '../src/lib/prisma',
  '../src/middleware/auth',
  '../src/services/config.service',
  '../src/services/yelii.service',
  '../src/services/cinetpay.service',
  '../src/services/receipt',
  '../src/services/audit.service',
  '../src/services/payment-status.service',
  '../src/services/payment-batch.service',
  '../src/services/notification',
]

let app: express.Express

beforeAll(async () => {
  vi.resetModules()
  const [{ paymentsRouter }, { errorHandler }] = await Promise.all([
    import('../src/routes/payments'),
    import('../src/middleware/errorHandler'),
  ])
  app = express()
  app.use(express.json())
  app.use('/api/payments', paymentsRouter)
  app.use(errorHandler)
})

afterAll(() => {
  for (const moduleId of mockedModules) vi.doUnmock(moduleId)
  vi.resetModules()
})

beforeEach(() => {
  vi.clearAllMocks()
  state.role = 'COLLECTEUR'
  state.userId = 'collector-test'
  state.existingReservation = null
  state.statusContribution = {
    id: 'contribution-test',
    externalTransactionId: 'transaction-test',
    collecteurId: 'collector-test',
    membre: { userId: 'member-test' },
    statut: 'EN_ATTENTE_CONFIRMATION',
    paymentStatus: 'PROCESSING',
    receiptUrl: null,
  }
  state.createdContribution = {
    id: 'contribution-created-test',
    membreId: 'member-profile-test',
    rubriqueId: 'rubrique-test',
    montant: 100,
    modePaiement: 'MTN_MOMO',
    statut: 'EN_ATTENTE_CONFIRMATION',
    paymentStatus: 'PENDING',
  }
  state.yeliiResult = null
})

describe('POST /api/payments/initiate — réservation déjà en cours', () => {
  it('renvoie la réservation existante sans appeler Yelii ni créer un second débit', async () => {
    state.existingReservation = {
      id: 'contribution-existing-test',
      collecteurId: 'collector-test',
      externalTransactionId: null,
      paymentUrl: null,
      paymentStatus: 'PENDING',
    }

    const response = await request(app)
      .post('/api/payments/initiate')
      .set('x-test-user', 'COLLECTEUR:collector-test')
      .send({
        membreId: 'member-profile-test',
        rubriqueId: 'rubrique-test',
        montant: 100,
        modePaiement: 'YELII',
        mobileMoneyPhone: '670000001',
        paymentChannel: 'MTN',
      })

    expect(response.status, JSON.stringify(response.body)).toBe(409)
    expect(response.body).toEqual({
      success: false,
      error: {
        code: 'PAYMENT_INITIALIZATION_IN_PROGRESS',
        message: 'L’initialisation de ce paiement est déjà en cours. Vérifiez son statut dans quelques instants.',
      },
      data: {
        contributionId: 'contribution-existing-test',
        status: 'PENDING',
        paymentStatus: 'PENDING',
      },
    })
    expect(prisma.$transaction).toHaveBeenCalledOnce()
    expect(prismaTx.contribution.findFirst).toHaveBeenCalledOnce()
    expect(prismaTx.contribution.create).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
    expect(yelii.initiateYeliiPayment).not.toHaveBeenCalled()
  })

  it.each([false, true])('refuse la réservation d’un autre collecteur sans divulgation (transaction prête : %s)', async ready => {
    state.existingReservation = {
      id: 'contribution-private-test',
      collecteurId: 'collector-other',
      externalTransactionId: ready ? 'transaction-private-test' : null,
      paymentUrl: ready ? 'https://provider.example.test/private-payment' : null,
      paymentStatus: ready ? 'PROCESSING' : 'PENDING',
    }

    const response = await request(app)
      .post('/api/payments/initiate')
      .set('x-test-user', 'COLLECTEUR:collector-test')
      .send({
        membreId: 'member-profile-test',
        rubriqueId: 'rubrique-test',
        montant: 100,
        modePaiement: 'YELII',
        mobileMoneyPhone: '670000001',
        paymentChannel: 'MTN',
      })

    expect(response.status, JSON.stringify(response.body)).toBe(409)
    expect(response.body.error.code).toBe('PAYMENT_OWNED_BY_OTHER_COLLECTOR')
    expect(response.body).not.toHaveProperty('data')
    expect(JSON.stringify(response.body)).not.toContain('contribution-private-test')
    expect(JSON.stringify(response.body)).not.toContain('transaction-private-test')
    expect(JSON.stringify(response.body)).not.toContain('https://provider.example.test/private-payment')
    expect(prismaTx.contribution.create).not.toHaveBeenCalled()
    expect(yelii.initiateYeliiPayment).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
  })

  it('autorise la reprise par le collecteur lui-même propriétaire du membre', async () => {
    state.existingReservation = {
      id: 'contribution-own-member-test',
      collecteurId: 'collector-other',
      externalTransactionId: null,
      paymentUrl: null,
      paymentStatus: 'PENDING',
    }

    const response = await request(app)
      .post('/api/payments/initiate')
      .set('x-test-user', 'COLLECTEUR:member-test')
      .send({
        membreId: 'member-profile-test',
        rubriqueId: 'rubrique-test',
        montant: 100,
        modePaiement: 'YELII',
        mobileMoneyPhone: '670000001',
        paymentChannel: 'MTN',
      })

    expect(response.status, JSON.stringify(response.body)).toBe(409)
    expect(response.body.error.code).toBe('PAYMENT_INITIALIZATION_IN_PROGRESS')
    expect(response.body.data.contributionId).toBe('contribution-own-member-test')
    expect(prismaTx.contribution.create).not.toHaveBeenCalled()
    expect(yelii.initiateYeliiPayment).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
  })
})

describe('POST /api/payments/initiate — statut après réponse Yelii', () => {
  const requestBody = {
    membreId: 'member-profile-test',
    rubriqueId: 'rubrique-test',
    montant: 100,
    modePaiement: 'YELII',
    mobileMoneyPhone: '670000001',
    paymentChannel: 'MTN',
  }
  const rawProviderDetail = 'detail-provider-secret-must-not-be-stored'

  it.each([
    ['YELII_PROVIDER_REJECTED', 422],
    ['YELII_VALIDATION', 400],
  ] as const)('annule une réponse définitive %s sans stocker les détails prestataire', async (code, expectedStatus) => {
    state.yeliiResult = {
      success: false,
      transactionId: '',
      status: 'failed',
      code,
      message: rawProviderDetail,
    }

    const response = await request(app)
      .post('/api/payments/initiate')
      .set('x-test-user', 'COLLECTEUR:collector-test')
      .send(requestBody)

    expect(response.status).toBe(expectedStatus)
    expect(response.body.success).toBe(false)
    expect(prisma.$transaction).toHaveBeenCalledOnce()
    expect(prismaTx.contribution.create).toHaveBeenCalledOnce()
    expect(audit).toHaveBeenCalledOnce()
    expect(yelii.initiateYeliiPayment).toHaveBeenCalledOnce()
    expect(prisma.contribution.update).toHaveBeenCalledWith({
      where: { id: 'contribution-created-test' },
      data: {
        paymentStatus: 'FAILED',
        statut: 'ANNULE',
        litigeMotif: 'Paiement Mobile Money refusé ou rejeté par le prestataire.',
      },
    })
    expect(JSON.stringify(prisma.contribution.update.mock.calls)).not.toContain(rawProviderDetail)
  })

  it.each(['YELII_UNAVAILABLE', 'YELII_INVALID_RESPONSE'] as const)(
    'conserve le statut en vérification pour une réponse incertaine %s',
    async code => {
      state.yeliiResult = {
        success: false,
        transactionId: '',
        status: 'failed',
        code,
        message: rawProviderDetail,
      }

      const response = await request(app)
        .post('/api/payments/initiate')
        .set('x-test-user', 'COLLECTEUR:collector-test')
        .send(requestBody)

      expect(response.status).toBe(502)
      expect(response.body.error.code).toBe('YELII_INITIALIZATION_UNCERTAIN')
      expect(prisma.$transaction).toHaveBeenCalledOnce()
      expect(prismaTx.contribution.create).toHaveBeenCalledOnce()
      expect(audit).toHaveBeenCalledOnce()
      expect(yelii.initiateYeliiPayment).toHaveBeenCalledOnce()
      expect(prisma.contribution.update).toHaveBeenCalledWith({
        where: { id: 'contribution-created-test' },
        data: { paymentStatus: 'PROCESSING', statut: 'EN_ATTENTE_CONFIRMATION' },
      })
      expect(JSON.stringify(prisma.contribution.update.mock.calls)).not.toContain(rawProviderDetail)
    }
  )
})

describe('GET /api/payments/status/:id — périmètre d’accès', () => {
  function getStatus(id = 'contribution-test', user = 'COLLECTEUR:collector-test') {
    return request(app).get(`/api/payments/status/${id}`).set('x-test-user', user)
  }

  it('refuse un collecteur sans lien avant la synchronisation', async () => {
    state.statusContribution = {
      ...(state.statusContribution ?? {}),
      collecteurId: 'collector-autre',
      membre: { userId: 'member-autre' },
    }

    const response = await getStatus()

    expect(response.status).toBe(403)
    expect(response.body.error.code).toBe('INSUFFICIENT_PERMISSIONS')
    expect(syncStatus).not.toHaveBeenCalled()
  })

  it('autorise le collecteur affecté à la contribution', async () => {
    const response = await getStatus()

    expect(response.status).toBe(200)
    expect(response.body.data.id).toBe('contribution-test')
    expect(syncStatus).toHaveBeenCalledOnce()
  })

  it('autorise le collecteur propriétaire du membre lié, y compris par id transaction', async () => {
    state.statusContribution = {
      ...(state.statusContribution ?? {}),
      collecteurId: 'collector-autre',
      membre: { userId: 'collector-test' },
    }

    const response = await getStatus('transaction-test')

    expect(response.status).toBe(200)
    expect(response.body.data.id).toBe('contribution-test')
    expect(syncStatus).toHaveBeenCalledOnce()
  })

  it('conserve l’accès MEMBRE à son paiement et refuse celui d’un autre membre', async () => {
    state.statusContribution = {
      ...(state.statusContribution ?? {}),
      collecteurId: 'collector-autre',
      membre: { userId: 'member-test' },
    }
    const ownResponse = await getStatus('contribution-test', 'MEMBRE:member-test')
    expect(ownResponse.status).toBe(200)

    vi.clearAllMocks()
    state.statusContribution = {
      ...(state.statusContribution ?? {}),
      collecteurId: 'collector-autre',
      membre: { userId: 'member-autre' },
    }
    prisma.contribution.findUnique.mockResolvedValue({ membreId: 'member-profile-other' })
    prisma.membre.findFirst.mockResolvedValue({ id: 'member-profile-test' })

    const otherResponse = await getStatus('contribution-test', 'MEMBRE:member-test')
    expect(otherResponse.status).toBe(403)
    expect(otherResponse.body.error.code).toBe('INSUFFICIENT_PERMISSIONS')
    expect(syncStatus).not.toHaveBeenCalled()
  })

  it.each(['TRESORIER:tresorier-test', 'ADMIN:admin-test'])(
    'conserve l’accès du personnel supérieur (%s)',
    async user => {
      state.statusContribution = {
        ...(state.statusContribution ?? {}),
        collecteurId: 'collector-autre',
        membre: { userId: 'member-autre' },
      }

      const response = await getStatus('contribution-test', user)

      expect(response.status).toBe(200)
      expect(syncStatus).toHaveBeenCalledOnce()
    }
  )

  it('renvoie 404 sans synchroniser une contribution absente', async () => {
    state.statusContribution = null

    const response = await getStatus('absent-test')

    expect(response.status).toBe(404)
    expect(response.body.error.code).toBe('NOT_FOUND')
    expect(syncStatus).not.toHaveBeenCalled()
  })
})
