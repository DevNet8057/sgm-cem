import { describe, expect, it } from 'vitest'
import { emailSchema } from './auth-validation'

describe('schéma de connexion par email', () => {
  it('accepte le mot de passe provisoire 123', () => {
    expect(emailSchema.safeParse({ email: 'membre@example.test', password: '123' }).success).toBe(true)
  })

  it('accepte un mot de passe existant de six caractères ou plus', () => {
    expect(emailSchema.safeParse({ email: 'membre@example.test', password: 'Mdp2026' }).success).toBe(true)
  })

  it('refuse un mot de passe vide', () => {
    const result = emailSchema.safeParse({ email: 'membre@example.test', password: '' })

    expect(result.success).toBe(false)
  })
})
