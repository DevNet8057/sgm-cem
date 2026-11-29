import { getConfig } from '../services/config.service'
import { Server as SocketIOServer } from 'socket.io'
import type { Server as HttpServer } from 'http'
import jwt from 'jsonwebtoken'
import { getJwtSecret } from './security'
import { getPrisma } from './prisma'

interface JwtPayload {
  userId: string
  role: string
  email: string
  impersonatedBy?: string
}

let io: SocketIOServer | null = null

export function initSocketIO(server: HttpServer): SocketIOServer {
  const allowedOrigins = (getConfig('APP_URL') ?? 'http://localhost:3000')
    .split(',')
    .map(o => o.trim())
    .filter(Boolean)

  // Même règle que le CORS Express (index.ts) : origines APP_URL, plus
  // toute origine localhost hors production (lanceur dev sur port variable).
  const localOriginPattern = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/
  io = new SocketIOServer(server, {
    cors: {
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) return callback(null, true)
        if (process.env.NODE_ENV !== 'production' && localOriginPattern.test(origin)) return callback(null, true)
        callback(new Error('Not allowed by CORS'))
      },
      credentials: true,
    },
    path: '/socket.io',
  })

  // Verify JWT from access_token HttpOnly cookie in the upgrade request
  io.use(async (socket, next) => {
    try {
      const cookieHeader = socket.handshake.headers.cookie ?? ''
      const tokenEntry = cookieHeader.split(';').map(c => c.trim()).find(c => c.startsWith('access_token='))
      const token = tokenEntry ? decodeURIComponent(tokenEntry.slice('access_token='.length)) : undefined

      if (!token) { next(new Error('Authentication required')); return }

      const payload = jwt.verify(token, getJwtSecret()) as JwtPayload

      // Un compte provisoire ne doit pas recevoir les événements métier avant
      // d'avoir remplacé son mot de passe. L'impersonation développeur reste
      // autorisée, comme dans le panneau d'administration.
      if (!payload.impersonatedBy) {
        const user = await getPrisma().user.findUnique({
          where: { id: payload.userId },
          select: { mustChangePassword: true },
        })
        if (!user || user.mustChangePassword) {
          next(new Error('PASSWORD_CHANGE_REQUIRED'))
          return
        }
      }

      socket.data.user = payload
      next()
    } catch {
      next(new Error('Invalid token'))
    }
  })

  io.on('connection', (socket) => {
    const user = socket.data.user as JwtPayload
    socket.join(`user:${user.userId}`)
    socket.join(`role:${user.role}`)
  })

  return io
}

export function broadcastToUser(userId: string, event: string, data: unknown): void {
  io?.to(`user:${userId}`).emit(event, data)
}

export function disconnectUserSockets(userId: string): void {
  io?.in(`user:${userId}`).disconnectSockets(true)
}

export function broadcastToRole(role: string, event: string, data: unknown): void {
  io?.to(`role:${role}`).emit(event, data)
}

export function broadcastToAll(event: string, data: unknown): void {
  io?.emit(event, data)
}
