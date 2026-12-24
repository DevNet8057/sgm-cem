import { Router } from 'express'
import bcrypt from 'bcrypt'
import { z } from 'zod'
import { PrismaClient } from '@prisma/client'
import { authenticate } from '../middleware/auth'
import { requireLevel, requireRole } from '../middleware/rbac'
import { AppError } from '../middleware/errorHandler'
import { reserveMemberIds } from '../services/member-id.service'
import { disconnectUserSockets } from '../lib/socket'

const router = Router()
const prisma = new PrismaClient()
// Hiérarchie DEVELOPER (niveau 6) > ADMIN (niveau 5) : un ADMIN ne peut pas
// modifier/désactiver/réinitialiser un compte DEVELOPER — sinon il pourrait
// contourner la restriction du panneau développeur.
function assertCanManageTarget(requesterRole: string, targetRole: string) {
  if (targetRole === 'DEVELOPER' && requesterRole !== 'DEVELOPER') {
    throw new AppError('INSUFFICIENT_PERMISSIONS', 'Seul un DEVELOPER peut gérer un compte DEVELOPER', 403)
  }
}

// ── List all users (ADMIN only) ───────────────────────────────────────
router.get('/', authenticate, requireRole('ADMIN', 'DEVELOPER'), async (req, res) => {
  const users = await prisma.user.findMany({
    select: {
      id: true, memberId: true, firstName: true, lastName: true,
      fullName: true, email: true, phone: true, photoUrl: true, role: true,
      isActive: true, mustChangePassword: true, lastLoginAt: true,
      createdAt: true,
    },
    orderBy: [{ role: 'asc' }, { fullName: 'asc' }],
  })
  res.json({ success: true, data: users })
})

// ── Create user (ADMIN only) ──────────────────────────────────────────
router.post('/', authenticate, requireRole('ADMIN', 'DEVELOPER'), async (req, res) => {
  const schema = z.object({
    firstName: z.string().min(1),
    lastName:  z.string().min(1),
    email:     z.string().email(),
    phone:     z.string().optional(),
    role:      z.enum(['ADMIN', 'TRESORIER', 'RESPONSABLE', 'ADJOINT_RESPONSABLE', 'COLLECTEUR', 'MEMBRE']),
    password:  z.string().min(8).optional(),
    categorie: z.enum(['MCE_EN_SERVICE', 'ENFANTS', 'DIASPORA']).default('MCE_EN_SERVICE'),
    groupe: z.enum(['TEMPLE', 'MVOG_BETSI', 'BISCUITERIE', 'OBILI', 'SCIENCES', 'POLYTECHNIQUE']).default('TEMPLE'),
    statut: z.enum(['EN_OBSERVATION', 'EN_SUIVI', 'FIN_DE_SUIVI', 'DIASPORA']).default('EN_SUIVI'),
    profilFinancier: z.enum(['TRAVAILLEUR', 'ETUDIANT', 'COUPLE']).default('TRAVAILLEUR'),
    profession: z.string().optional(),
  })
  const data = schema.parse(req.body)
  const fullName = `${data.firstName} ${data.lastName}`

  const existing = await prisma.user.findUnique({ where: { email: data.email } })
  if (existing) throw new AppError('DUPLICATE', 'Un compte avec cet email existe déjà', 409)

  const rawPassword = data.password ?? '123'
  const passwordHash = await bcrypt.hash(rawPassword, 12)

  const user = await prisma.$transaction(async tx => {
    const [memberId] = await reserveMemberIds(tx, 1)
    const createdUser = await tx.user.create({
      data: {
        firstName: data.firstName,
        lastName: data.lastName,
        fullName,
        email: data.email,
        phone: data.phone ?? null,
        passwordHash,
        role: data.role,
        memberId,
        isActive: true,
        mustChangePassword: true,
      },
      select: {
        id: true, memberId: true, firstName: true, lastName: true,
        fullName: true, email: true, role: true, isActive: true,
        mustChangePassword: true, createdAt: true,
      },
    })
    await tx.membre.create({
      data: {
        userId: createdUser.id,
        memberId,
        categorie: data.categorie,
        groupe: data.groupe,
        statut: data.statut,
        profilFinancier: data.profilFinancier,
        profession: data.profession,
        phone: data.phone ?? null,
        email: data.email,
        isActive: true,
      },
    })
    return createdUser
  })

  await prisma.auditLog.create({
    data: {
      userId: req.user!.userId,
      userName: req.user!.email,
      action: 'CREATE',
      entityType: 'User',
      entityId: user.id,
      details: { role: data.role, email: data.email },
    },
  })

  res.setHeader('Cache-Control', 'no-store')
  res.status(201).json({
    success: true,
    data: { ...user, temporaryPassword: rawPassword },
    message: 'Compte créé. Transmettez le mot de passe temporaire à son destinataire.',
  })
})

// ── Update user (ADMIN only) ──────────────────────────────────────────
router.patch('/:id', authenticate, requireRole('ADMIN', 'DEVELOPER'), async (req, res) => {
  const id = String(req.params.id)
  const schema = z.object({
    firstName: z.string().min(1).optional(),
    lastName:  z.string().min(1).optional(),
    email:     z.string().email().optional(),
    phone:     z.string().optional().nullable(),
    role:      z.enum(['ADMIN', 'TRESORIER', 'RESPONSABLE', 'ADJOINT_RESPONSABLE', 'COLLECTEUR', 'MEMBRE']).optional(),
  })
  const data = schema.parse(req.body)

  const user = await prisma.user.findUnique({ where: { id } })
  if (!user) throw new AppError('NOT_FOUND', 'Utilisateur introuvable', 404)
  assertCanManageTarget(req.user!.role, user.role)

  const update: Record<string, unknown> = { ...data }
  if (data.firstName || data.lastName) {
    const first = data.firstName ?? user.firstName
    const last  = data.lastName  ?? user.lastName
    update.fullName = `${first} ${last}`
  }

  const updated = await prisma.$transaction(async tx => {
    const result = await tx.user.update({
      where: { id },
      data: update,
      select: {
        id: true, memberId: true, firstName: true, lastName: true,
        fullName: true, email: true, phone: true, role: true, isActive: true,
        mustChangePassword: true,
      },
    })
    await tx.membre.upsert({
      where: { userId: id },
      update: { email: result.email, phone: result.phone },
      create: {
        userId: id,
        memberId: result.memberId,
        categorie: 'MCE_EN_SERVICE',
        groupe: 'TEMPLE',
        statut: 'EN_SUIVI',
        profilFinancier: 'TRAVAILLEUR',
        email: result.email,
        phone: result.phone,
        isActive: result.isActive,
      },
    })
    return result
  })

  await prisma.auditLog.create({
    data: {
      userId: req.user!.userId,
      userName: req.user!.email,
      action: 'UPDATE',
      entityType: 'User',
      entityId: id,
      details: data,
    },
  })

  res.json({ success: true, data: updated })
})

// ── Toggle active (ADMIN only) ────────────────────────────────────────
router.patch('/:id/toggle-active', authenticate, requireRole('ADMIN', 'DEVELOPER'), async (req, res) => {
  const id = String(req.params.id)
  const user = await prisma.user.findUnique({ where: { id } })
  if (!user) throw new AppError('NOT_FOUND', 'Utilisateur introuvable', 404)
  assertCanManageTarget(req.user!.role, user.role)
  if (user.id === req.user!.userId) {
    throw new AppError('BUSINESS_RULE', 'Vous ne pouvez pas désactiver votre propre compte', 400)
  }

  const updated = await prisma.user.update({
    where: { id },
    data: { isActive: !user.isActive },
    select: { id: true, isActive: true, fullName: true },
  })

  if (!updated.isActive) {
    await prisma.userSession.deleteMany({ where: { userId: id } })
    disconnectUserSockets(id)
  }
  await prisma.auditLog.create({
    data: {
      userId: req.user!.userId,
      userName: req.user!.email,
      action: 'UPDATE',
      entityType: 'User',
      entityId: id,
      details: { action: updated.isActive ? 'account_unblocked' : 'account_blocked' },
    },
  })

  res.json({ success: true, data: updated })
})

router.delete('/:id', authenticate, requireRole('ADMIN', 'DEVELOPER'), async (req, res) => {
  const id = String(req.params.id)
  if (id === req.user!.userId) throw new AppError('BUSINESS_RULE', 'Vous ne pouvez pas supprimer votre propre compte', 400)
  const target = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true, fullName: true } })
  if (!target) throw new AppError('NOT_FOUND', 'Utilisateur introuvable', 404)
  assertCanManageTarget(req.user!.role, target.role)

  const [member, contributions, confirmedContributions, rubriques, publicCollectes, commissions, auditLogs, notifications, documents, transfers, deposits, subscriptions, activitySessions, configChanges, configHistory] = await Promise.all([
    prisma.membre.count({ where: { userId: id } }),
    prisma.contribution.count({ where: { collecteurId: id } }),
    prisma.contribution.count({ where: { confirmedById: id } }),
    prisma.rubrique.count({ where: { createdById: id } }),
    prisma.collectePublique.count({ where: { createdById: id } }),
    prisma.commission.count({ where: { responsableId: id } }),
    prisma.auditLog.count({ where: { userId: id } }),
    prisma.notification.count({ where: { userId: id } }),
    prisma.document.count({ where: { uploadedById: id } }),
    prisma.fundsTransfer.count({ where: { OR: [{ senderId: id }, { receiverId: id }] } }),
    prisma.bankDeposit.count({ where: { depositedById: id } }),
    prisma.pushSubscription.count({ where: { userId: id } }),
    prisma.activitySession.count({ where: { userId: id } }),
    prisma.systemConfig.count({ where: { updatedBy: id } }),
    prisma.systemConfigHistory.count({ where: { changedBy: id } }),
  ])
  if (member + contributions + confirmedContributions + rubriques + publicCollectes + commissions + auditLogs + notifications + documents + transfers + deposits + subscriptions + activitySessions + configChanges + configHistory > 0) {
    throw new AppError('BUSINESS_RULE', 'Ce compte possède un historique ou des données liées. Désactivez-le pour conserver la traçabilité.', 409)
  }

  await prisma.$transaction(async tx => {
    await tx.userSession.deleteMany({ where: { userId: id } })
    await tx.user.delete({ where: { id } })
    await tx.auditLog.create({
      data: {
        userId: req.user!.userId,
        userName: req.user!.email,
        action: 'DELETE',
        entityType: 'User',
        entityId: id,
        details: { action: 'account_deleted', targetName: target.fullName, targetRole: target.role },
      },
    })
  })
  disconnectUserSockets(id)
  res.json({ success: true, data: { id, deleted: true } })
})

// ── Reset password (ADMIN only) ───────────────────────────────────────
router.post('/:id/reset-password', authenticate, requireRole('ADMIN', 'DEVELOPER'), async (req, res) => {
  const id = String(req.params.id)
  const { password } = z.object({ password: z.string().min(8).optional() }).parse(req.body)

  const user = await prisma.user.findUnique({ where: { id } })
  if (!user) throw new AppError('NOT_FOUND', 'Utilisateur introuvable', 404)
  assertCanManageTarget(req.user!.role, user.role)

  const rawPassword = password ?? '123'
  const passwordHash = await bcrypt.hash(rawPassword, 12)

  await prisma.user.update({
    where: { id },
    data: { passwordHash, mustChangePassword: true },
  })

  // Invalider toutes les sessions existantes
  await prisma.userSession.deleteMany({ where: { userId: id } })
  disconnectUserSockets(id)

  await prisma.auditLog.create({
    data: {
      userId: req.user!.userId,
      userName: req.user!.email,
      action: 'UPDATE',
      entityType: 'User',
      entityId: id,
      details: { action: 'password_reset' },
    },
  })

  res.setHeader('Cache-Control', 'no-store')
  res.json({
    success: true,
    data: { temporaryPassword: rawPassword },
    message: 'Mot de passe réinitialisé. Transmettez le mot de passe temporaire à son destinataire.',
  })
})

export { router as usersRouter }
