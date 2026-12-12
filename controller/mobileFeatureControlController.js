const Institution = require('../models/InstutionModel')
const { FEATURE_KEYS, WHATSAPP_CLICK_KEYS, normalizeFeatures, institutionCodeFilter, whatsappClickStatus } = require('../utils/schoolFeatures')
const { isSuperAdmin } = require('../utils/schoolGroupAccess')
const { accessState } = require('../utils/platformAccess')

const SCHOOL_FEATURES = [
  { key: 'teacherAttendance', label: 'Teacher attendance' },
  { key: 'leave', label: 'Leave' },
  { key: 'transport', label: 'Transport' },
  { key: 'hostel', label: 'Hostel' },
  { key: 'store', label: 'School Store' },
  { key: 'assignment', label: 'Assignments' },
  { key: 'onlineExam', label: 'Online Exam' },
  { key: 'library', label: 'Library' },
]

const WHATSAPP_FEATURES = [
  { key: 'whatsappNotice', label: 'School notice' },
  { key: 'whatsappExamNotice', label: 'Exam date' },
  { key: 'whatsappExamResult', label: 'Exam result' },
  { key: 'whatsappFeeDemand', label: 'Fee demand' },
  { key: 'whatsappFeeReceipt', label: 'Fee receipt' },
  { key: 'whatsappStudentAttendance', label: 'Student attendance' },
  { key: 'whatsappTeacherAttendance', label: 'Teacher attendance' },
  { key: 'whatsappSalary', label: 'Teacher salary' },
  { key: 'whatsappLeave', label: 'Teacher leave' },
]

const deny = (req, res) => {
  if (!isSuperAdmin(req.user)) {
    res.status(403).json({ success: false, message: 'Only Super Admin can control school features' })
    return true
  }
  return false
}

const schoolCodeOf = (req) =>
  String(req.query.institutionCode || req.body?.institutionCode || '').trim()

const show = async (req, res) => {
  try {
    if (deny(req, res)) return
    const code = schoolCodeOf(req)
    if (!code) return res.status(400).json({ success: false, message: 'Select a school first' })
    const institution = await Institution.findOne(institutionCodeFilter(code)).select('Features WhatsAppClickLimits WhatsAppClickUsed WebAccessBlocked MobileAccessBlocked Instution_Id Instution_Name').lean()
    if (!institution) return res.status(404).json({ success: false, message: 'School not found' })
    return res.json({
      success: true,
      data: {
        code: institution.Instution_Id,
        name: institution.Instution_Name || institution.Instution_Id,
        features: normalizeFeatures(institution.Features),
        whatsappClicks: whatsappClickStatus(institution),
        access: accessState(institution),
        schoolFeatures: SCHOOL_FEATURES,
        whatsappFeatures: WHATSAPP_FEATURES,
      },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not load feature control' })
  }
}

const update = async (req, res) => {
  try {
    if (deny(req, res)) return
    const code = schoolCodeOf(req)
    if (!code) return res.status(400).json({ success: false, message: 'Select a school first' })
    const platform = String(req.body?.accessPlatform || '').trim().toLowerCase()
    if (platform === 'web' || platform === 'mobile') {
      if (typeof req.body?.accessBlocked !== 'boolean') {
        return res.status(400).json({ success: false, message: 'Choose block or unblock' })
      }
      const institution = await Institution.findOne(institutionCodeFilter(code))
      if (!institution) return res.status(404).json({ success: false, message: 'School not found' })
      if (platform === 'web') institution.WebAccessBlocked = req.body.accessBlocked
      else institution.MobileAccessBlocked = req.body.accessBlocked
      await institution.save()
      const access = accessState(institution)
      const label = platform === 'web' ? 'Web ERP' : 'Mobile app'
      return res.json({
        success: true,
        message: req.body.accessBlocked ? `${label} is blocked for this school` : `${label} is open for this school`,
        access,
      })
    }
    const key = String(req.body?.key || '').trim()
    const enabled = req.body?.enabled
    const hasLimit = Object.prototype.hasOwnProperty.call(req.body || {}, 'clickLimit')
    const hasEnabled = typeof enabled === 'boolean'
    if (!FEATURE_KEYS.includes(key) || (!hasEnabled && !hasLimit)) {
      return res.status(400).json({ success: false, message: 'Choose a feature and turn it on or off' })
    }
    const institution = await Institution.findOne(institutionCodeFilter(code))
    if (!institution) return res.status(404).json({ success: false, message: 'School not found' })
    const label = [...SCHOOL_FEATURES, ...WHATSAPP_FEATURES].find((item) => item.key === key)?.label || key
    if (hasLimit) {
      if (!WHATSAPP_CLICK_KEYS.includes(key)) {
        return res.status(400).json({ success: false, message: 'Click counts are only for WhatsApp buttons' })
      }
      const raw = req.body.clickLimit
      let limit = null
      if (raw !== null && raw !== undefined && raw !== '') {
        const number = Number(raw)
        if (!Number.isInteger(number) || number < 0 || number > 1000000) {
          return res.status(400).json({ success: false, message: 'Enter a whole number of clicks, or leave it blank for no limit' })
        }
        limit = number
      }
      const limits = { ...(institution.WhatsAppClickLimits?.toObject?.() || institution.WhatsAppClickLimits || {}) }
      const used = { ...(institution.WhatsAppClickUsed?.toObject?.() || institution.WhatsAppClickUsed || {}) }
      if (limit == null) {
        delete limits[key]
        delete used[key]
      } else {
        limits[key] = limit
        used[key] = 0
      }
      institution.WhatsAppClickLimits = limits
      institution.WhatsAppClickUsed = used
      institution.markModified('WhatsAppClickLimits')
      institution.markModified('WhatsAppClickUsed')
    }
    let current = normalizeFeatures(institution.Features)
    if (hasEnabled) {
      current[key] = enabled
      institution.Features = current
      institution.markModified('Features')
    }
    await institution.save()
    const clicks = whatsappClickStatus(institution)
    const limitNote = !hasLimit
      ? ''
      : clicks[key]?.limit == null
        ? `${label} has no click limit`
        : `${label} can be used ${clicks[key].limit} time${clicks[key].limit === 1 ? '' : 's'}`
    return res.json({
      success: true,
      message: hasEnabled ? (enabled ? `${label} is on` : `${label} is off`) : limitNote,
      data: current,
      whatsappClicks: clicks,
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not update this feature' })
  }
}

module.exports = { show, update }
