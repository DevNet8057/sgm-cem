import { z } from 'zod'

export const emailSchema = z.object({
  email: z.string().email('Adresse email invalide'),
  password: z.string().min(1, 'Renseignez le mot de passe'),
})

export type EmailForm = z.infer<typeof emailSchema>
