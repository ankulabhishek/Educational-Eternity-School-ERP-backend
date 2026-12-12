const WhatsAppLog = require('../models/whatsappLogModel')
const { logger } = require('./logger')

const countryCode = () => String(process.env.WHATSAPP_COUNTRY_CODE || '91').replace(/\D/g, '') || '91'

const configured = () =>
  Boolean(String(process.env.META_ACCESS_TOKEN || '').trim() && String(process.env.PHONE_NUMBER_ID || '').trim())

const wantsWhatsApp = (body) =>
  body?.sendWhatsApp === true || String(body?.sendWhatsApp || '').toLowerCase() === 'true'

const normalizePhone = (raw) => {
  let digits = String(raw || '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1)
  if (digits.length === 10) digits = `${countryCode()}${digits}`
  if (digits.length < 11 || digits.length > 15) return ''
  return digits
}

const sanitizeParam = (value) => {
  const text = String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
  if (!text) return 'Not set'
  return text.slice(0, 900)
}

const writeLog = async (entry) => {
  try {
    await WhatsAppLog.create(entry)
  } catch (error) {
    logger.error('WhatsApp log failed', { message: error.message })
  }
}

const sendTemplate = async ({
  instutionCode,
  kind,
  to,
  recipientName = '',
  template,
  headerParams = [],
  bodyParams = [],
  meta = {},
}) => {
  const phone = normalizePhone(to)
  const header = headerParams.map(sanitizeParam)
  const params = bodyParams.map(sanitizeParam)
  const components = []
  if (header.length) {
    components.push({
      type: 'header',
      parameters: header.map((text) => ({ type: 'text', text })),
    })
  }
  if (params.length) {
    components.push({
      type: 'body',
      parameters: params.map((text) => ({ type: 'text', text })),
    })
  }
  const base = {
    InstutionCode: String(instutionCode || '').trim(),
    Kind: kind,
    RecipientName: recipientName,
    To: phone || String(to || '').trim(),
    Template: template,
    Meta: meta,
  }
  if (!phone) {
    await writeLog({ ...base, Success: false, Error: 'No usable phone number on the record' })
    return { ok: false, error: 'No usable phone number on the record' }
  }
  if (!configured()) {
    await writeLog({ ...base, Success: false, Error: 'WhatsApp is not configured' })
    return { ok: false, error: 'WhatsApp is not configured' }
  }

  try {
    const response = await fetch(
      `https://graph.facebook.com/v21.0/${String(process.env.PHONE_NUMBER_ID).trim()}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${String(process.env.META_ACCESS_TOKEN).trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: phone,
          type: 'template',
          template: {
            name: template,
            language: { code: String(process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en').trim() || 'en' },
            components,
          },
        }),
      }
    )
    const payload = await response.json().catch(() => ({}))
    const messageId = String(payload?.messages?.[0]?.id || '').trim()
    const graph = {
      httpStatus: response.status,
      messageId,
      messageStatus: payload?.messages?.[0]?.message_status || '',
      contact: payload?.contacts?.[0]?.wa_id || '',
      errorCode: payload?.error?.code || null,
      errorSubcode: payload?.error?.error_subcode || null,
      error: payload?.error?.message || '',
    }
    if (!response.ok) {
      const metaMessage = String(payload?.error?.message || '')
      const expired = payload?.error?.code === 190 || /session has expired|authentication error/i.test(metaMessage)
      const error = expired
        ? 'The WhatsApp access token has expired. Generate a new token in Meta, put it in META_ACCESS_TOKEN, and restart the server.'
        : (metaMessage || `WhatsApp request failed (${response.status})`)
      await writeLog({
        ...base,
        Success: false,
        Error: error,
        Meta: { ...meta, graph },
      })
      return { ok: false, error, graph }
    }
    if (!messageId) {
      const error = 'Meta accepted the request but did not return a message id'
      await writeLog({
        ...base,
        Success: false,
        Error: error,
        Meta: { ...meta, graph },
      })
      return { ok: false, error, graph }
    }
    await writeLog({
      ...base,
      Success: true,
      Error: '',
      Meta: { ...meta, graph, messageId },
    })
    return { ok: true, messageId, graph }
  } catch (error) {
    await writeLog({ ...base, Success: false, Error: error.message || 'Could not reach WhatsApp' })
    return { ok: false, error: error.message || 'Could not reach WhatsApp' }
  }
}

module.exports = { configured, wantsWhatsApp, normalizePhone, sendTemplate }
