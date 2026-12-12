const SchoolGroup = require('../models/schoolGroupModel')

const normalizeRole = (role) =>
  String(role || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')

const isManagement = (user) => normalizeRole(user?.UserType) === 'management'
const isSuperAdmin = (user) => normalizeRole(user?.UserType) === 'superadmin'

const groupCodeOf = (user) => String(user?.SchoolGroupCode || '').trim()

const loadGroupForUser = async (user) => {
  const code = groupCodeOf(user)
  if (!code) return null
  return SchoolGroup.findOne({ GroupCode: code, Status: { $ne: false } }).lean()
}

const institutionCodesForGroup = (group) =>
  [...new Set((Array.isArray(group?.InstutionCodes) ? group.InstutionCodes : []).map((code) => String(code || '').trim()).filter(Boolean))]

const institutionCodesForUser = async (user) => {
  const group = await loadGroupForUser(user)
  return institutionCodesForGroup(group)
}

module.exports = {
  normalizeRole,
  isManagement,
  isSuperAdmin,
  groupCodeOf,
  loadGroupForUser,
  institutionCodesForGroup,
  institutionCodesForUser,
}
