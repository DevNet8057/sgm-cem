import { Router } from 'express'
import { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { authenticate } from '../middleware/auth'
import { requireLevel } from '../middleware/rbac'
import { requireRole } from '../middleware/rbac'
import { generateFinancialReportPdf } from '../services/financial-report'

const router = Router()
const prisma = new PrismaClient()

export async function computeDashboardStats(requestedYear?: number, requestedMonth?: number) {
  const now = new Date()
  const year = requestedYear || now.getFullYear()
  const month = requestedMonth && requestedMonth >= 1 && requestedMonth <= 12 ? requestedMonth : undefined
  const startOfYear = new Date(year, 0, 1)
  const endOfYear = new Date(year, 11, 31, 23, 59, 59, 999)
  const startOfPeriod = month ? new Date(year, month - 1, 1) : startOfYear
  const endOfPeriod = month ? new Date(year, month, 0, 23, 59, 59, 999) : endOfYear
  const periodFilter = { gte: startOfPeriod, lte: endOfPeriod }

  const [
    totalMembres,
    membresEnRetard,
    pendingConfirmations,
    litiges,
    totalPeriod,
    recentContributions,
    rubriquesOuvertes,
    confirmedContributions,
    allYearContributions,
  ] = await Promise.all([
    prisma.membre.count({ where: { isActive: true } }),
    prisma.membre.count({ where: { statut: { in: ['EN_OBSERVATION', 'EN_SUIVI'] } } }),
    prisma.contribution.count({ where: { statut: 'EN_ATTENTE_CONFIRMATION', createdAt: periodFilter } }),
    prisma.contribution.count({ where: { statut: 'LITIGE', createdAt: periodFilter } }),
    prisma.contribution.aggregate({
      where: { statut: 'CONFIRME', createdAt: periodFilter },
      _sum: { montant: true },
      _count: true,
    }),
    prisma.contribution.findMany({
      where: { createdAt: periodFilter, statut: { in: ['CONFIRME', 'EN_ATTENTE_CONFIRMATION', 'LITIGE'] } },
      take: 10,
      orderBy: { createdAt: 'desc' },
      include: {
        membre: { include: { user: { select: { fullName: true, photoUrl: true } } } },
        rubrique: { select: { title: true, code: true } },
        collecteur: { select: { fullName: true } },
      }
    }),
    prisma.rubrique.findMany({
      where: { status: 'OUVERTE' },
      include: { _count: { select: { contributions: true } } },
      orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
      take: 8
    }),
    prisma.contribution.findMany({
      where: { statut: 'CONFIRME', createdAt: periodFilter },
      include: {
        membre: { include: { user: { select: { fullName: true, photoUrl: true } } } },
        rubrique: { select: { id: true, code: true, title: true, targetAmount: true } },
      }
    }),
    prisma.contribution.findMany({
      where: { createdAt: periodFilter },
      select: { statut: true },
    }),
  ])

  const rubriquesActives = await Promise.all(rubriquesOuvertes.map(async rubrique => {
    const agg = await prisma.contribution.aggregate({
      where: { rubriqueId: rubrique.id, statut: 'CONFIRME', createdAt: periodFilter },
      _sum: { montant: true },
      _count: true,
    })
    return {
      ...rubrique,
      totalCollecte: agg._sum.montant ?? 0,
      nbContributions: agg._count,
    }
  }))

  const topContributorsMap = new Map<string, { membreId: string; fullName: string; photoUrl: string | null; total: number; count: number }>()
  const modeMap = new Map<string, { modePaiement: string; total: number; count: number }>()
  const rubriqueMap = new Map<string, { rubriqueId: string; code: string; title: string; targetAmount?: number; total: number; count: number }>()

  for (const contribution of confirmedContributions) {
    // Contributions publiques sans membre (contributeurs externes) : exclues du classement
    // "top contributeurs" qui ne concerne que les membres — elles restent comptées dans
    // les totaux par mode de paiement et par rubrique ci-dessous.
    if (contribution.membre && contribution.membreId) {
      const contributor = topContributorsMap.get(contribution.membreId) ?? {
        membreId: contribution.membreId,
        fullName: contribution.membre.user.fullName,
        photoUrl: contribution.membre.user.photoUrl,
        total: 0,
        count: 0,
      }
      contributor.total += contribution.montant
      contributor.count += 1
      topContributorsMap.set(contribution.membreId, contributor)
    }

    const mode = modeMap.get(contribution.modePaiement) ?? {
      modePaiement: contribution.modePaiement,
      total: 0,
      count: 0,
    }
    mode.total += contribution.montant
    mode.count += 1
    modeMap.set(contribution.modePaiement, mode)

    const rubrique = rubriqueMap.get(contribution.rubriqueId) ?? {
      rubriqueId: contribution.rubriqueId,
      code: contribution.rubrique.code,
      title: contribution.rubrique.title,
      targetAmount: contribution.rubrique.targetAmount ?? undefined,
      total: 0,
      count: 0,
    }
    rubrique.total += contribution.montant
    rubrique.count += 1
    rubriqueMap.set(contribution.rubriqueId, rubrique)
  }

  const topContributors = Array.from(topContributorsMap.values())
    .sort((a, b) => b.total - a.total)
    .slice(0, 5)

  const modePaiementStats = Array.from(modeMap.values())
    .map(item => ({
      ...item,
      share: confirmedContributions.length ? Math.round((item.count / confirmedContributions.length) * 100) : 0,
    }))
    .sort((a, b) => b.count - a.count)

  const contributionRates = Array.from(rubriqueMap.values())
    .map(item => ({
      ...item,
      rate: item.targetAmount ? Math.round((item.total / item.targetAmount) * 100) : null,
    }))
    .sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0))
    .slice(0, 8)

  const totalContributions = allYearContributions.length
  const confirmedCount = allYearContributions.filter(c => c.statut === 'CONFIRME').length
  const pendingCount = allYearContributions.filter(c => c.statut === 'EN_ATTENTE_CONFIRMATION').length
  const litigeCount = allYearContributions.filter(c => c.statut === 'LITIGE').length
  const globalConfirmationRate = totalContributions ? Math.round((confirmedCount / totalContributions) * 100) : 0

  return {
    year,
    month: month ?? null,
    totalMembres,
    membresEnRetard,
    pendingConfirmations,
    litiges,
    // Ces deux champs historiques sont conservés pour les clients existants.
    // La période sélectionnée est toujours renvoyée explicitement afin que les
    // tableaux de bord historiques ne mélangent jamais deux mois/années.
    totalCollectedMonth: totalPeriod._sum.montant ?? 0,
    totalCollectedYear: totalPeriod._sum.montant ?? 0,
    totalCollectedPeriod: totalPeriod._sum.montant ?? 0,
    totalConfirmedContributions: totalPeriod._count,
    globalConfirmationRate,
    contributionStatus: {
      confirmed: confirmedCount,
      pending: pendingCount,
      litiges: litigeCount,
      total: totalContributions,
    },
    mostUsedPaymentMode: modePaiementStats[0] ?? null,
    topContributor: topContributors[0] ?? null,
    topContributors,
    modePaiementStats,
    contributionRates,
    recentContributions,
    rubriquesActives,
  }
}

router.get('/dashboard', authenticate, requireLevel(3), async (req, res) => {
  const rawYear = Number(req.query.year)
  const rawMonth = Number(req.query.month)
  const year = Number.isInteger(rawYear) && rawYear >= 2000 && rawYear <= 2100 ? rawYear : undefined
  const month = Number.isInteger(rawMonth) && rawMonth >= 1 && rawMonth <= 12 ? rawMonth : undefined
  const data = await computeDashboardStats(year, month)
  res.json({ success: true, data })
})

const LIEUX_DE_CULTE = ['TEMPLE', 'MVOG_BETSI', 'BISCUITERIE', 'OBILI', 'SCIENCES', 'POLYTECHNIQUE'] as const

router.get('/annexes', authenticate, requireLevel(3), async (_req, res) => {
  const groups = await prisma.membre.groupBy({
    by: ['groupe'],
    where: { isActive: true },
    _count: { _all: true },
    orderBy: { groupe: 'asc' },
  })
  const counts = new Map(groups.map(item => [item.groupe, item._count._all]))
  res.json({ success: true, data: LIEUX_DE_CULTE.map(lieu => ({ lieu, membres: counts.get(lieu) ?? 0 })) })
})

router.get('/financial-objectives', authenticate, requireLevel(4), async (req, res) => {
  const year = z.coerce.number().int().min(2000).max(2100).catch(new Date().getFullYear()).parse(req.query.year)
  const start = new Date(year, 0, 1)
  const end = new Date(year + 1, 0, 1)
  const rubriques = await prisma.rubrique.findMany({
    where: { fiscalYear: year, targetAmount: { not: null } },
    select: { id: true, code: true, title: true, targetAmount: true },
    orderBy: { title: 'asc' },
  })
  const totals = rubriques.length ? await prisma.contribution.groupBy({
    by: ['rubriqueId'],
    where: { rubriqueId: { in: rubriques.map(item => item.id) }, statut: 'CONFIRME', createdAt: { gte: start, lt: end } },
    _sum: { montant: true },
  }) : []
  const collectedByRubrique = new Map(totals.map(item => [item.rubriqueId, item._sum.montant ?? 0]))
  const items = rubriques.map(item => ({
    ...item,
    targetAmount: item.targetAmount ?? 0,
    collected: collectedByRubrique.get(item.id) ?? 0,
    percent: item.targetAmount ? Math.round((collectedByRubrique.get(item.id) ?? 0) / item.targetAmount * 100) : 0,
  }))
  const target = items.reduce((sum, item) => sum + item.targetAmount, 0)
  const collected = items.reduce((sum, item) => sum + item.collected, 0)
  res.json({ success: true, data: { year, target, collected, percent: target ? Math.round(collected / target * 100) : 0, items } })
})

router.get('/admin-summary', authenticate, requireRole('ADMIN', 'DEVELOPER'), async (_req, res) => {
  const now = new Date()
  const onlineSince = new Date(now.getTime() - 90_000)
  const yearStart = new Date(now.getFullYear(), 0, 1)
  const [users, sessions, cancelledTransfers, recentActions] = await Promise.all([
    prisma.user.groupBy({ by: ['isActive', 'role'], _count: { _all: true } }),
    prisma.activitySession.findMany({
      where: { endedAt: null, authExpiresAt: { gte: now }, lastSeenAt: { gte: onlineSince } },
      select: { userId: true },
    }),
    prisma.fundsTransfer.count({ where: { status: 'CANCELLED', cancelledAt: { gte: yearStart } } }),
    prisma.auditLog.findMany({
      take: 8,
      orderBy: { createdAt: 'desc' },
      select: { id: true, userName: true, action: true, entityType: true, createdAt: true },
    }),
  ])
  const activeUsers = users.filter(item => item.isActive).reduce((sum, item) => sum + item._count._all, 0)
  const inactiveUsers = users.filter(item => !item.isActive).reduce((sum, item) => sum + item._count._all, 0)
  res.json({ success: true, data: {
    totalUsers: activeUsers + inactiveUsers,
    activeUsers,
    inactiveUsers,
    onlineUsers: new Set(sessions.map(item => item.userId)).size,
    cancelledTransfers,
    recentActions: recentActions.map(item => ({ ...item, createdAt: item.createdAt.toISOString() })),
  } })
})

/**
 * GET /api/stats/financial-report.pdf
 * Rapport financier annuel — PDF branché à la même identité visuelle que
 * les reçus et bordereaux. Remplace l'ancien flux popup + impression navigateur.
 */
router.get('/financial-report.pdf', authenticate, requireLevel(3), async (req, res) => {
  const year = parseInt(req.query.year as string) || undefined
  const pdf = await generateFinancialReportPdf(year)
  const disposition = req.query.download === '1' ? 'attachment' : 'inline'
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', `${disposition}; filename="Rapport-Financier-CEM-${year ?? new Date().getFullYear()}.pdf"`)
  res.send(pdf)
})

router.get('/monthly', authenticate, requireLevel(3), async (req, res) => {
  const year = parseInt(req.query.year as string) || new Date().getFullYear()

  const monthly = await Promise.all(
    Array.from({ length: 12 }, (_, i) => i).map(async (month) => {
      const start = new Date(year, month, 1)
      const end = new Date(year, month + 1, 0, 23, 59, 59, 999)
      const [confirmed, pending, litiges] = await Promise.all([
        prisma.contribution.aggregate({
          where: { statut: 'CONFIRME', createdAt: { gte: start, lte: end } },
          _sum: { montant: true },
          _count: true
        }),
        prisma.contribution.count({
          where: { statut: 'EN_ATTENTE_CONFIRMATION', createdAt: { gte: start, lte: end } }
        }),
        prisma.contribution.count({
          where: { statut: 'LITIGE', createdAt: { gte: start, lte: end } }
        }),
      ])

      const totalCount = confirmed._count + pending + litiges
      return {
        month: month + 1,
        label: new Date(year, month).toLocaleDateString('fr-FR', { month: 'short' }),
        total: confirmed._sum.montant ?? 0,
        count: confirmed._count,
        pending,
        litiges,
        confirmationRate: totalCount ? Math.round((confirmed._count / totalCount) * 100) : 0,
      }
    })
  )

  res.json({ success: true, data: monthly })
})

export { router as statsRouter }
