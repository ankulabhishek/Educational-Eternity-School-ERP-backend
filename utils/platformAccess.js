const Institution = require('../models/InstutionModel')
const { institutionCodeFilter } = require('./schoolFeatures')

const normalizeRole = (value) => String(value || '').trim().toLowerCase().replace(/\s+/g, '')

const isSuperAdminRole = (userType) => normalizeRole(userType) === 'superadmin'

const isManagementRole = (userType) => normalizeRole(userType) === 'management'

const requestPlatform = (req) => {
  const header = String(req.headers?.['x-client-platform'] || '').trim().toLowerCase()
  if (header === 'mobile' || header === 'web') return header
  if (String(req.user?.client || '').toLowerCase() === 'mobile') return 'mobile'
  const path = String(req.originalUrl || req.url || '')
  if (path.includes('/mobile/')) return 'mobile'
  return 'web'
}

const blockMessage = (platform, scope) => {
  const place = platform === 'mobile' ? 'mobile app' : 'web app'
  if (scope === 'group') return `The ${place} is blocked for your schools.`
  return `The ${place} is blocked for this school.`
}

const isAccessBlocked = async (code, platform) => {
  const value = String(code || '').trim()
  if (!value || value.toLowerCase() === 'system') return false
  const institution = await Institution.findOne(institutionCodeFilter(value))
    .select('WebAccessBlocked MobileAccessBlocked')
    .lean()
  if (!institution) return false
  return platform === 'mobile' ? institution.MobileAccessBlocked === true : institution.WebAccessBlocked === true
}

const blockedResponse = (platform, scope) => ({
  success: false,
  code: 'PLATFORM_BLOCKED',
  platform,
  message: blockMessage(platform, scope),
})

const managementTargetBlocked = async (user, platform, targetCode) => {
  const code = String(targetCode || '').trim()
  if (!code) return false
  const { institutionCodesForUser } = require('./schoolGroupAccess')
  const codes = await institutionCodesForUser(user)
  const allowed = codes.some((item) => item.toLowerCase() === code.toLowerCase())
  if (!allowed) return false
  return isAccessBlocked(code, platform)
}

const managementLoginBlocked = async (user, platform) => {
  const { institutionCodesForUser } = require('./schoolGroupAccess')
  const codes = await institutionCodesForUser(user)
  if (!codes.length) return false
  const flags = await Promise.all(codes.map((code) => isAccessBlocked(code, platform)))
  return flags.every(Boolean)
}

const accessState = (institution) => ({
  webBlocked: institution?.WebAccessBlocked === true,
  mobileBlocked: institution?.MobileAccessBlocked === true,
})

module.exports = {
  isSuperAdminRole,
  isManagementRole,
  requestPlatform,
  isAccessBlocked,
  managementTargetBlocked,
  managementLoginBlocked,
  blockMessage,
  blockedResponse,
  accessState,
}
