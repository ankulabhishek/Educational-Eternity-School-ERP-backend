const AuditLog = require('../models/auditLogModel')
const { isSuperAdmin } = require('../utils/schoolGroupAccess')

const deny = (req, res) => {
  if (!isSuperAdmin(req.user)) {
    res.status(403).json({ success: false, message: 'Only Super Admin can view audit logs' })
    return true
  }
  return false
}

const schoolCodeOf = (req) =>
  String(req.query.institutionCode || req.body?.institutionCode || req.headers['x-target-institution-code'] || '').trim()

const parseDates = (raw) => {
  const text = Array.isArray(raw) ? raw.join(',') : String(raw || '')
  return [...new Set(text.split(/[, ]+/).map((part) => part.trim()).filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day)))]
}

const dayBounds = (day) => ({
  from: new Date(`${day}T00:00:00.000+05:30`),
  to: new Date(`${day}T23:59:59.999+05:30`),
})

const buildFilter = (code, dates, q, feature, rangeFrom, rangeTo) => {
  const clauses = [{ InstutionCode: code }]
  const windows = []
  for (const day of dates) {
    const { from, to } = dayBounds(day)
    windows.push({ ActionAt: { $gte: from, $lte: to } })
  }
  if (rangeFrom && rangeTo) {
    const start = dayBounds(rangeFrom).from
    const end = dayBounds(rangeTo).to
    if (start <= end) windows.push({ ActionAt: { $gte: start, $lte: end } })
  }
  if (windows.length === 1) clauses.push(windows[0])
  else if (windows.length > 1) clauses.push({ $or: windows })
  const moduleName = String(feature || '').trim()
  if (moduleName && moduleName.toLowerCase() !== 'all') {
    clauses.push({ Feature: moduleName })
  }
  if (q) {
    clauses.push({
      $or: [
        { UserEmail: { $regex: q, $options: 'i' } },
        { UserType: { $regex: q, $options: 'i' } },
        { Feature: { $regex: q, $options: 'i' } },
        { Operation: { $regex: q, $options: 'i' } },
        { Path: { $regex: q, $options: 'i' } },
        { 'Meta.summary': { $regex: q, $options: 'i' } },
      ],
    })
  }
  return clauses.length === 1 ? clauses[0] : { $and: clauses }
}

const list = async (req, res) => {
  try {
    if (deny(req, res)) return
    const code = schoolCodeOf(req)
    if (!code) return res.status(400).json({ success: false, message: 'Select a school first' })
    const dates = parseDates(req.query.dates || req.query.date)
    const from = parseDates(req.query.from)[0] || ''
    const to = parseDates(req.query.to)[0] || ''
    const q = String(req.query.q || '').trim()
    const feature = String(req.query.feature || req.query.module || '').trim()
    const logs = await AuditLog.find(buildFilter(code, dates, q, feature, from, to)).sort({ ActionAt: -1 }).limit(400).lean()
    return res.json({ success: true, data: logs, totalRecords: logs.length })
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not load audit logs' })
  }
}

const destroy = async (req, res) => {
  try {
    if (deny(req, res)) return
    const code = schoolCodeOf(req)
    if (!code) return res.status(400).json({ success: false, message: 'Select a school first' })
    const row = await AuditLog.findOneAndDelete({ _id: req.params.id, InstutionCode: code })
    if (!row) return res.status(404).json({ success: false, message: 'Log not found for this school' })
    return res.json({ success: true, message: 'Audit log deleted' })
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not delete this log' })
  }
}

const destroyMany = async (req, res) => {
  try {
    if (deny(req, res)) return
    const code = schoolCodeOf(req)
    if (!code) return res.status(400).json({ success: false, message: 'Select a school first' })
    const dates = parseDates(req.body?.dates || req.query.dates || req.body?.date)
    const from = parseDates(req.body?.from || req.query.from)[0] || ''
    const to = parseDates(req.body?.to || req.query.to)[0] || ''
    const clearAll = String(req.query.all || req.body?.all || '') === '1'
    if (!dates.length && !(from && to) && !clearAll) {
      return res.status(400).json({ success: false, message: 'Choose at least one date before clearing logs' })
    }
    const result = await AuditLog.deleteMany(buildFilter(code, dates, '', '', from, to))
    const count = result.deletedCount || 0
    return res.json({
      success: true,
      message: count ? `Cleared ${count} log${count === 1 ? '' : 's'}` : 'No logs to clear',
      data: { deleted: count },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not delete logs' })
  }
}

module.exports = { list, destroy, destroyMany }
