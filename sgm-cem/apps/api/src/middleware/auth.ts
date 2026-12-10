import type { Request, Response, NextFunction } from 'express'
import jwt from 'jsonwebtoken'
import { AppError } from './errorHandler'
import { getJwtSecret } from '../lib/security'
import { getPrisma } from '../lib/prisma'

interface JwtPayload {
  userId: string
  role: string
  email: string
  // Présent uniquement quand un DEVELOPER est connecté "en tant que" cet
  // utilisateur (impersonation) — contient l'id du développeur initiateur.
  impersonatedBy?: string
}

declare global {
  namespace Express {
    interface Request {
      user?: JwtPayload
    }
  }
}

export async function authenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  // Cookie HttpOnly takes priority; fall back to Authorization header for API clients
  const cookieToken: string | undefined = req.cookies?.access_token
  const header = req.headers.authorization
  const token = cookieToken ?? (header?.startsWith('Bearer ') ? header.slice(7) : undefined)

  if (!token) throw new AppError('ACCESS_DENIED', 'Token manquant', 401)

  let payload: JwtPayload
  try {
    payload = jwt.verify(token, getJwtSecret()) as JwtPayload
  } catch (error) {
    const msg = error instanceof jwt.TokenExpiredError ? 'Token expiré' : 'Token invalide'
    throw new AppError('ACCESS_DENIED', msg, 401)
  }

  req.user = payload
  const user = await getPrisma().user.findUnique({
    where: { id: payload.userId },
    select: { mustChangePassword: true },
  })

  const allowedDuringPasswordChange = payload.impersonatedBy || (
    req.baseUrl === '/api/auth' && (
      (req.method === 'GET' && req.path === '/me') ||
      (req.method === 'POST' && ['/change-password', '/logout', '/refresh'].includes(req.path))
    )
  )

  if (user?.mustChangePassword && !allowedDuringPasswordChange) {
    throw new AppError(
      'PASSWORD_CHANGE_REQUIRED',
      'Vous devez changer votre mot de passe avant d’accéder à cette fonctionnalité.',
      403,
    )
  }

  next()
}
