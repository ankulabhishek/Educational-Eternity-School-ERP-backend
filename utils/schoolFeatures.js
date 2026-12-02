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

const whatsappFeatureEnabled = async (user, key) => {
  const code = String(user?.InstutionCode || '').trim()
  if (!code || !FEATURE_KEYS.includes(key)) return false
  const Institution = require('../models/InstutionModel')
  const institution = await Institution.findOne(institutionCodeFilter(code)).select('Features').lean()
  return normalizeFeatures(institution?.Features)[key] === true
}

module.exports = {
  FEATURE_KEYS,
  normalizeFeatures,
  featureForApiPath,
  institutionCodeFilter,
  whatsappFeatureEnabled,
}
