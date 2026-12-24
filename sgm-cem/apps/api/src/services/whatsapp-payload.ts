export interface WhatsAppTemplateSettings {
  name: string
  language: string
}

export function buildUtilityTemplatePayload(
  to: string, message: string, settings: WhatsAppTemplateSettings,
) {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'template',
    template: {
      name: settings.name,
      language: { code: settings.language },
      components: [{ type: 'body', parameters: [{ type: 'text', text: message }] }],
    },
  }
}

export function buildOtpTemplatePayload(
  to: string, code: string, settings: WhatsAppTemplateSettings,
) {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'template',
    template: {
      name: settings.name,
      language: { code: settings.language },
      components: [
        { type: 'body', parameters: [{ type: 'text', text: code }] },
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: 'COPY_CODE' }] },
      ],
    },
  }
}

export function hasAcceptedWhatsAppMessage(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false
  const message = (data as { messages?: Array<{ id?: unknown; message_status?: unknown }> }).messages?.[0]
  return typeof message?.id === 'string' && message.id.length > 0 && message.message_status !== 'paused'
}
