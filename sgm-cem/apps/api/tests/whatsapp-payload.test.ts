import { describe, expect, it } from 'vitest'
import {
  buildOtpTemplatePayload,
  buildUtilityTemplatePayload,
  hasAcceptedWhatsAppMessage,
} from '../src/services/whatsapp-payload'

describe('payloads WhatsApp 360dialog', () => {
  it('construit un modèle OTP d’authentification en gardant les zéros du code', () => {
    expect(buildOtpTemplatePayload('237677123456', '001234', {
      name: 'sgm_cem_login_otp', language: 'fr',
    })).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '237677123456',
      type: 'template',
      template: {
        name: 'sgm_cem_login_otp',
        language: { code: 'fr' },
        components: [
          { type: 'body', parameters: [{ type: 'text', text: '001234' }] },
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: 'COPY_CODE' }] },
        ],
      },
    })
  })

  it('envoie le texte variable dans le paramètre du modèle Utility', () => {
    expect(buildUtilityTemplatePayload('33612345678', 'Paiement confirmé : 10 000 FCFA', {
      name: 'sgm_cem_notification', language: 'fr',
    })).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '33612345678',
      type: 'template',
      template: {
        name: 'sgm_cem_notification',
        language: { code: 'fr' },
        components: [{ type: 'body', parameters: [{ type: 'text', text: 'Paiement confirmé : 10 000 FCFA' }] }],
      },
    })
  })

  it('ne considère accepté que le message avec identifiant et non suspendu', () => {
    expect(hasAcceptedWhatsAppMessage({ messages: [{ id: 'wamid.123' }] })).toBe(true)
    expect(hasAcceptedWhatsAppMessage({ messages: [{ id: 'wamid.123', message_status: 'paused' }] })).toBe(false)
    expect(hasAcceptedWhatsAppMessage({ messages: [] })).toBe(false)
    expect(hasAcceptedWhatsAppMessage(null)).toBe(false)
  })
})
