const FEATURE_KEYS = [
  'teacherAttendance',
  'leave',
  'transport',
  'hostel',
  'store',
  'assignment',
  'onlineExam',
  'library',
  'whatsappNotice',
  'whatsappExamNotice',
  'whatsappExamResult',
  'whatsappFeeDemand',
  'whatsappFeeReceipt',
  'whatsappStudentAttendance',
  'whatsappTeacherAttendance',
  'whatsappSalary',
  'whatsappLeave',
]

const featureIsOn = (value) => value === true || value === 'true' || value === 1

const normalizeFeatures = (raw) => {
  const source = raw && typeof raw === 'object' ? raw : {}
  return FEATURE_KEYS.reduce((features, key) => {
    features[key] = featureIsOn(source[key])
    return features
  }, {})
}

const institutionCodeFilter = (code) => {
  const value = String(code || '').trim()
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return { Instution_Id: new RegExp(`^${escaped}$`, 'i') }
}

const featureForApiPath = (path) => {
  const value = String(path || '')
  if (value.includes('/teacher-attendance')) return 'teacherAttendance'
  if (value.includes('/leave')) return 'leave'
  if (value.includes('/transport')) return 'transport'
  if (value.includes('/hostel')) return 'hostel'
  if (value.includes('/store')) return 'store'
  if (value.includes('/assignment') || value.includes('/homework')) return 'assignment'
  if (value.includes('/online-exam')) return 'onlineExam'
  if (value.includes('/library')) return 'library'
  return null
}

const WHATSAPP_CLICK_KEYS = FEATURE_KEYS.filter((key) => key.startsWith('whatsapp'))

const WHATSAPP_CLICK_LABELS = {
  whatsappNotice: 'School notice',
  whatsappExamNotice: 'Exam date',
  whatsappExamResult: 'Exam result',
  whatsappFeeDemand: 'Fee demand',
  whatsappFeeReceipt: 'Fee receipt',
  whatsappStudentAttendance: 'Student attendance',
  whatsappTeacherAttendance: 'Teacher attendance',
  whatsappSalary: 'Teacher salary',
  whatsappLeave: 'Teacher leave',
}

const whatsappFeatureEnabled = async (user, key) => {
  const code = String(user?.InstutionCode || '').trim()
  if (!code || !FEATURE_KEYS.includes(key)) return false
  const Institution = require('../models/InstutionModel')
  const institution = await Institution.findOne(institutionCodeFilter(code)).select('Features').lean()
  return normalizeFeatures(institution?.Features)[key] === true
}

const clickBag = (raw) => (raw && typeof raw === 'object' ? raw : {})

const clickLimitOf = (raw, key) => {
  const source = clickBag(raw)
  if (!Object.prototype.hasOwnProperty.call(source, key)) return null
  const value = source[key]
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0) return null
  return Math.floor(number)
}

const clickUsedOf = (raw, key) => {
  const number = Number(clickBag(raw)[key])
  if (!Number.isFinite(number) || number < 0) return 0
  return Math.floor(number)
}

const whatsappClickStatus = (institution) => WHATSAPP_CLICK_KEYS.reduce((status, key) => {
  const limit = clickLimitOf(institution?.WhatsAppClickLimits, key)
  const used = clickUsedOf(institution?.WhatsAppClickUsed, key)
  status[key] = {
    limit,
    used: limit == null ? 0 : Math.min(used, limit),
    remaining: limit == null ? null : Math.max(0, limit - used),
  }
  return status
}, {})

const clickMessage = (key, code) => {
  if (code === 'PLAN_REQUIRED') return 'Please upgrade your plan to use this feature.'
  const label = WHATSAPP_CLICK_LABELS[key] || 'WhatsApp'
  return `The ${label} WhatsApp button has no clicks left.`
}

const assertWhatsAppClick = async (user, key) => {
  if (!(await whatsappFeatureEnabled(user, key))) {
    return { ok: false, code: 'PLAN_REQUIRED', message: clickMessage(key, 'PLAN_REQUIRED') }
  }
  const code = String(user?.InstutionCode || '').trim()
  const Institution = require('../models/InstutionModel')
  const school = await Institution.findOne(institutionCodeFilter(code)).select('WhatsAppClickLimits WhatsAppClickUsed').lean()
  const limit = clickLimitOf(school?.WhatsAppClickLimits, key)
  if (limit == null) return { ok: true }
  if (clickUsedOf(school?.WhatsAppClickUsed, key) >= limit) {
    return { ok: false, code: 'CLICK_LIMIT', message: clickMessage(key, 'CLICK_LIMIT') }
  }
  return { ok: true }
}

const takeWhatsAppClick = async (user, key) => {
  const peek = await assertWhatsAppClick(user, key)
  if (!peek.ok) return peek
  const code = String(user?.InstutionCode || '').trim()
  const Institution = require('../models/InstutionModel')
  const school = await Institution.findOne(institutionCodeFilter(code)).select('WhatsAppClickLimits').lean()
  if (clickLimitOf(school?.WhatsAppClickLimits, key) == null) return { ok: true }
  const updated = await Institution.findOneAndUpdate(
    {
      ...institutionCodeFilter(code),
      $expr: {
        $lt: [
          { $ifNull: [`$WhatsAppClickUsed.${key}`, 0] },
          { $ifNull: [`$WhatsAppClickLimits.${key}`, -1] },
        ],
      },
    },
    { $inc: { [`WhatsAppClickUsed.${key}`]: 1 } },
    { new: true },
  )
  if (updated) return { ok: true }
  const again = await assertWhatsAppClick(user, key)
  if (!again.ok) return again
  const latest = await Institution.findOne(institutionCodeFilter(code)).select('WhatsAppClickLimits').lean()
  if (clickLimitOf(latest?.WhatsAppClickLimits, key) == null) return { ok: true }
  return { ok: false, code: 'CLICK_LIMIT', message: clickMessage(key, 'CLICK_LIMIT') }
}

module.exports = {
  FEATURE_KEYS,
  WHATSAPP_CLICK_KEYS,
  normalizeFeatures,
  featureForApiPath,
  institutionCodeFilter,
  whatsappFeatureEnabled,
  whatsappClickStatus,
  assertWhatsAppClick,
  takeWhatsAppClick,
}
