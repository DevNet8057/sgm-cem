import 'express-async-errors'
import express from 'express'
import cookieParser from 'cookie-parser'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const user = {
    findUnique: vi.fn(),
    update: vi.fn(),
  }
  const userSession = { create: vi.fn() }
  const auditLog = { create: vi.fn() }
  const state = { mustChangePassword: true, passwordHash: 'hashed-123' }
  const socketState: { middleware: unknown } = { middleware: null }
  const disconnectSockets = vi.fn()
  const socketServer = {
    use: vi.fn((middleware: unknown) => { socketState.middleware = middleware }),
    on: vi.fn(),
    in: vi.fn(() => ({ disconnectSockets })),
  }
  return {
    prisma: { user, userSession, auditLog },
    state,
    socketState,
    socketServer,
    disconnectSockets,
    user,
    userSession,
    compare: vi.fn(),
    sign: vi.fn(),
    verify: vi.fn(),
    hash: vi.fn(),
    audit: vi.fn(),
  }
})

vi.mock('@prisma/client', () => ({ PrismaClient: vi.fn(() => mocks.prisma) }))
vi.mock('bcrypt', () => ({ default: { compare: mocks.compare, hash: mocks.hash } }))
vi.mock('jsonwebtoken', () => ({ default: { sign: mocks.sign, verify: mocks.verify, TokenExpiredError: class TokenExpiredError extends Error {} } }))
vi.mock('socket.io', () => ({ Server: vi.fn(() => mocks.socketServer) }))
vi.mock('../src/lib/prisma', () => ({ getPrisma: () => mocks.prisma }))
vi.mock('../src/lib/security', () => ({
  getJwtSecret: () => 'test-jwt-secret',
  getRefreshTokenSecret: () => 'test-refresh-secret',
}))
vi.mock('../src/services/audit.service', () => ({ audit: mocks.audit }))
vi.mock('../src/services/notification', () => ({ sendSMS: vi.fn(), sendWhatsApp: vi.fn() }))
vi.mock('../src/services/config.service', () => ({ getConfig: () => '' }))
vi.mock('../src/services/activity-write.service', () => ({ closeActivitySessionForLogout: vi.fn() }))

import { authRouter } from '../src/routes/auth'
import { authenticate } from '../src/middleware/auth'
import { errorHandler } from '../src/middleware/errorHandler'
import { disconnectUserSockets, initSocketIO } from '../src/lib/socket'

const app = express()
app.use(express.json())
app.use(cookieParser())
app.use('/api/auth', authRouter)
app.get('/api/business/data*', authenticate, (_req, res) => res.json({ success: true, data: 'ok' }))
app.use(errorHandler)

const mockedModules = [
  '@prisma/client',
  'bcrypt',
  'jsonwebtoken',
  'socket.io',
  '../src/lib/prisma',
  '../src/lib/security',
  '../src/services/audit.service',
  '../src/services/notification',
  '../src/services/config.service',
  '../src/services/activity-write.service',
]

const provisionalUser = {
  id: 'member-id',
  firstName: 'Joël',
  lastName: 'Melen',
  fullName: 'Joël Melen',
  email: 'joel@example.test',
  role: 'MEMBRE',
  isActive: true,
  mustChangePassword: true,
  passwordHash: 'hashed-123',
  photoUrl: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.state.mustChangePassword = true
  mocks.state.passwordHash = 'hashed-123'
  mocks.user.findUnique.mockImplementation(async ({ select }: { select?: Record<string, boolean> }) => {
    if (select?.mustChangePassword === true && Object.keys(select).length === 1) {
      return { mustChangePassword: mocks.state.mustChangePassword }
    }
    return { ...provisionalUser, mustChangePassword: mocks.state.mustChangePassword, passwordHash: mocks.state.passwordHash }
  })
  mocks.user.update.mockImplementation(async ({ data }: { data: { passwordHash?: string; mustChangePassword?: boolean } }) => {
    if (data.passwordHash !== undefined) mocks.state.passwordHash = data.passwordHash
    if (data.mustChangePassword !== undefined) mocks.state.mustChangePassword = data.mustChangePassword
    return {}
  })
  mocks.userSession.create.mockResolvedValue({})
  mocks.prisma.auditLog.create.mockResolvedValue({})
  mocks.compare.mockResolvedValue(true)
  mocks.hash.mockResolvedValue('hashed-strong-password')
  mocks.sign.mockReturnValue('test-token')
  mocks.verify.mockReturnValue({
    userId: provisionalUser.id,
    role: provisionalUser.role,
    email: provisionalUser.email,
    mustChangePassword: false,
  })
  mocks.socketState.middleware = null
  mocks.socketServer.use.mockClear()
  mocks.socketServer.on.mockClear()
  mocks.socketServer.in.mockClear()
  mocks.disconnectSockets.mockClear()
  mocks.audit.mockResolvedValue(undefined)
})

afterAll(() => {
  for (const moduleId of mockedModules) vi.doUnmock(moduleId)
  vi.resetModules()
})

describe('POST /api/auth/login avec mot de passe provisoire', () => {
  it('connecte un compte dont le mot de passe provisoire est 123', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: provisionalUser.email, password: '123' })

    expect(response.status).toBe(200)
    expect(response.body.data.user.mustChangePassword).toBe(true)
    expect(mocks.compare).toHaveBeenCalledWith('123', provisionalUser.passwordHash)
    expect(mocks.userSession.create).toHaveBeenCalledOnce()
  })

  it('refuse un mot de passe vide avant la vérification bcrypt', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: provisionalUser.email, password: '' })

    expect(response.status).toBe(400)
    expect(mocks.user.findUnique).not.toHaveBeenCalled()
    expect(mocks.compare).not.toHaveBeenCalled()
  })

  it('transmet un mot de passe court non vide à la vérification bcrypt', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: provisionalUser.email, password: 'abcde' })

    expect(response.status).toBe(200)
    expect(mocks.compare).toHaveBeenCalledWith('abcde', provisionalUser.passwordHash)
  })

  it('bloque les routes métier selon la base puis les autorise après changement, malgré un JWT ancien', async () => {
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: provisionalUser.email, password: '123' })

    expect(login.status).toBe(200)
    const cookies = login.headers['set-cookie'] as string[]
    const accessCookie = cookies.find(cookie => cookie.startsWith('access_token='))?.split(';')[0]
    expect(accessCookie).toBeTruthy()

    const blocked = await request(app)
      .get('/api/business/data')
      .set('Cookie', accessCookie!)
    expect(blocked.status).toBe(403)
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED')

    const queryCannotBypass = await request(app)
      .get('/api/business/data?next=/api/auth/change-password')
      .set('Cookie', accessCookie!)
    expect(queryCannotBypass.status).toBe(403)

    const extraPathCannotBypass = await request(app)
      .get('/api/business/data/extra')
      .set('Cookie', accessCookie!)
    expect(extraPathCannotBypass.status).toBe(403)

    const me = await request(app)
      .get('/api/auth/me')
      .set('Cookie', accessCookie!)
    expect(me.status).toBe(200)
    expect(me.body.data.mustChangePassword).toBe(true)

    const changed = await request(app)
      .post('/api/auth/change-password')
      .set('Cookie', accessCookie!)
      .send({ currentPassword: '123', newPassword: 'NouveauMot9' })
    expect(changed.status).toBe(200)
    expect(mocks.state.mustChangePassword).toBe(false)

    const allowed = await request(app)
      .get('/api/business/data')
      .set('Cookie', accessCookie!)
    expect(allowed.status).toBe(200)
  })

  it('refuse une route protégée sans cookie de session', async () => {
    const response = await request(app).get('/api/business/data')

    expect(response.status).toBe(401)
    expect(mocks.verify).not.toHaveBeenCalled()
  })

  it('refuse le handshake Socket.IO tant que le mot de passe provisoire est actif', async () => {
    initSocketIO({} as never)
    const middleware = mocks.socketState.middleware as (
      socket: { handshake: { headers: { cookie: string } }; data: Record<string, unknown> },
      next: (error?: Error) => void,
    ) => Promise<void>
    const socket = { handshake: { headers: { cookie: 'access_token=test-token' } }, data: {} }
    const next = vi.fn()

    await middleware(socket, next)

    expect(next).toHaveBeenCalledOnce()
    expect(next.mock.calls[0][0]).toBeInstanceOf(Error)
    expect((next.mock.calls[0][0] as Error).message).toBe('PASSWORD_CHANGE_REQUIRED')
    expect(socket.data.user).toBeUndefined()
  })

  it('autorise le handshake Socket.IO après changement et expose le payload vérifié', async () => {
    mocks.state.mustChangePassword = false
    initSocketIO({} as never)
    const middleware = mocks.socketState.middleware as (
      socket: { handshake: { headers: { cookie: string } }; data: Record<string, unknown> },
      next: (error?: Error) => void,
    ) => Promise<void>
    const socket = { handshake: { headers: { cookie: 'access_token=test-token' } }, data: {} }
    const next = vi.fn()

    await middleware(socket, next)

    expect(next).toHaveBeenCalledOnce()
    expect(next).toHaveBeenCalledWith()
    expect(socket.data.user).toEqual(expect.objectContaining({ userId: provisionalUser.id, mustChangePassword: false }))
  })

  it('déconnecte les sockets de la salle personnelle lors de la révocation', () => {
    initSocketIO({} as never)

    disconnectUserSockets(provisionalUser.id)

    expect(mocks.socketServer.in).toHaveBeenCalledWith(`user:${provisionalUser.id}`)
    expect(mocks.disconnectSockets).toHaveBeenCalledWith(true)
  })
})
