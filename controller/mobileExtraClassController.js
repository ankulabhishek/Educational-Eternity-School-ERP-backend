/**
 * Mobile extra / additional class scheduling.
 * Staff (admin etc.) CRUD; teachers read only their own scheduled classes.
 */
const ExtraClass = require('../models/extraClassModel')
const Teacher = require('../models/teacherModel')
const { successResponse, errorResponse } = require('../utils/response')
const { notifyExtraClassScheduled } = require('../utils/studentNotices')

const schoolOf = (req) => String(req.user?.InstutionCode || '').trim()

const normalizeRole = (user) =>
  String(user?.UserType || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')

const SCHEDULER_ROLES = new Set([
  'admin',
  'organisation',
  'organization',
  'management',
  'superadmin',
  'examinationstaff',
])

const TEACHER_ROLES = new Set(['teacher', 'mentor'])

const canSchedule = (user) => SCHEDULER_ROLES.has(normalizeRole(user))
const isTeacher = (user) => TEACHER_ROLES.has(normalizeRole(user))

const pad2 = (n) => String(n).padStart(2, '0')

/** Normalize date input to Date + DateKey (YYYY-MM-DD). */
const parseClassDate = (raw) => {
  const text = String(raw || '').trim()
  if (!text) return null
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (iso) {
    const y = Number(iso[1])
    const m = Number(iso[2])
    const d = Number(iso[3])
    if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null
    return {
      ClassDate: new Date(Date.UTC(y, m - 1, d)),
      DateKey: `${iso[1]}-${iso[2]}-${iso[3]}`,
    }
  }
  const dt = new Date(text)
  if (Number.isNaN(dt.getTime())) return null
  const y = dt.getFullYear()
  const m = pad2(dt.getMonth() + 1)
  const d = pad2(dt.getDate())
  return {
    ClassDate: new Date(Date.UTC(y, dt.getMonth(), dt.getDate())),
    DateKey: `${y}-${m}-${d}`,
  }
}

const normalizeTime = (raw) => {
  const text = String(raw || '').trim()
  if (!text) return ''
  const ampm = text.match(/^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/)
  if (ampm) {
    let h = Number(ampm[1])
    const m = Number(ampm[2])
    const mer = ampm[3].toUpperCase()
    if (mer === 'PM' && h < 12) h += 12
    if (mer === 'AM' && h === 12) h = 0
    if (h > 23 || m > 59) return ''
    return `${pad2(h)}:${pad2(m)}`
  }
  const match = text.match(/^(\d{1,2}):(\d{2})/)
  if (!match) return ''
  const h = Number(match[1])
  const m = Number(match[2])
  if (h > 23 || m > 59) return ''
  return `${pad2(h)}:${pad2(m)}`
}

const memberIdOf = (user) => String(user?.MemberId || user?.Staff_Code || '').trim()

const displayNameOf = (user) =>
  [user?.FirstName || user?.First_Name, user?.LastName || user?.Last_Name]
    .filter(Boolean)
    .join(' ')
    .trim() || memberIdOf(user)

const resolveTeacher = async (instutionCode, teacherCode) => {
  const code = String(teacherCode || '').trim()
  if (!code) {
    return { Teacher_Code: '', Teacher_Name: '', Teacher_Id: null }
  }
  const or = [{ Staff_Code: code }, { Teacher_Id: code }]
  if (/^[a-f\d]{24}$/i.test(code)) or.push({ _id: code })
  const teacher = await Teacher.findOne({ InstutionCode: instutionCode, $or: or })
    .select('_id Staff_Code First_Name Last_Name Specialised_Subject')
    .lean()
  if (!teacher) {
    return { Teacher_Code: code, Teacher_Name: '', Teacher_Id: null }
  }
  const name = [teacher.First_Name, teacher.Last_Name].filter(Boolean).join(' ').trim()
  return {
    Teacher_Code: String(teacher.Staff_Code || code).trim(),
    Teacher_Name: name,
    Teacher_Id: teacher._id || null,
  }
}

const toView = (row) => {
  if (!row) return null
  const o = typeof row.toObject === 'function' ? row.toObject() : { ...row }
  o.id = String(o._id)
  return o
}

const list = async (req, res) => {
  try {
    const instutionCode = schoolOf(req)
    if (!instutionCode) return errorResponse(res, 'Institution context not found', 401)

    const filter = { InstutionCode: instutionCode }

    if (isTeacher(req.user) && !canSchedule(req.user)) {
      const code = memberIdOf(req.user)
      if (!code) return errorResponse(res, 'Teacher identity not found', 403)
      filter.Teacher_Code = code
    } else if (!canSchedule(req.user) && !isTeacher(req.user)) {
      return errorResponse(res, 'You cannot view extra classes', 403)
    }

    const teacherCode = String(req.query.Teacher_Code || req.query.teacherCode || '').trim()
    const classCode = String(req.query.ClassCode || req.query.classCode || '').trim()
    const status = String(req.query.Status || req.query.status || '').trim()
    const from = String(req.query.FromDate || req.query.from || '').trim()
    const to = String(req.query.ToDate || req.query.to || '').trim()
    const dateKey = String(req.query.DateKey || req.query.date || '').trim()
    const scope = String(req.query.scope || '').trim().toLowerCase() // upcoming | past | all

    if (teacherCode && canSchedule(req.user)) filter.Teacher_Code = teacherCode
    if (classCode) filter.ClassCode = classCode
    if (status) filter.Status = status
    if (dateKey) filter.DateKey = dateKey

    if (from || to) {
      filter.ClassDate = {}
      if (from) {
        const p = parseClassDate(from)
        if (p) filter.ClassDate.$gte = p.ClassDate
      }
      if (to) {
        const p = parseClassDate(to)
        if (p) filter.ClassDate.$lte = p.ClassDate
      }
    }

    const todayKey = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())

    if (!dateKey && scope === 'upcoming') {
      filter.DateKey = { $gte: todayKey }
      if (!status) filter.Status = { $ne: 'Cancelled' }
    } else if (!dateKey && scope === 'past') {
      filter.DateKey = { $lt: todayKey }
    }

    const page = Math.max(1, Number(req.query.PageNumber || req.query.page || 1) || 1)
    const pageSize = Math.min(500, Math.max(1, Number(req.query.PageSize || req.query.limit || 200) || 200))

    const [rows, total] = await Promise.all([
      ExtraClass.find(filter)
        .sort({ ClassDate: -1, StartTime: 1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      ExtraClass.countDocuments(filter),
    ])

    return successResponse(
      res,
      {
        items: rows.map(toView),
        total,
        page,
        pageSize,
      },
      'Extra classes retrieved'
    )
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to list extra classes', 500)
  }
}

const show = async (req, res) => {
  try {
    const instutionCode = schoolOf(req)
    if (!instutionCode) return errorResponse(res, 'Institution context not found', 401)
    const id = String(req.params.id || req.query.id || '').trim()
    if (!id) return errorResponse(res, 'Extra class id is required', 400)

    const row = await ExtraClass.findOne({ _id: id, InstutionCode: instutionCode }).lean()
    if (!row) return errorResponse(res, 'Extra class not found', 404)

    if (isTeacher(req.user) && !canSchedule(req.user)) {
      if (String(row.Teacher_Code) !== memberIdOf(req.user)) {
        return errorResponse(res, 'You can only view your own extra classes', 403)
      }
    } else if (!canSchedule(req.user)) {
      return errorResponse(res, 'You cannot view extra classes', 403)
    }

    return successResponse(res, toView(row), 'Extra class retrieved')
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to fetch extra class', 500)
  }
}

const store = async (req, res) => {
  try {
    if (!canSchedule(req.user)) {
      return errorResponse(res, 'Only authorized staff can schedule extra classes', 403)
    }
    const instutionCode = schoolOf(req)
    if (!instutionCode) return errorResponse(res, 'Institution context not found', 401)

    const body = req.body || {}
    const dateParts = parseClassDate(body.ClassDate || body.Date || body.date)
    if (!dateParts) return errorResponse(res, 'Choose a valid class date', 400)

    const startTime = normalizeTime(body.StartTime || body.startTime)
    if (!startTime) return errorResponse(res, 'Start time is required (HH:MM)', 400)
    const endTime = normalizeTime(body.EndTime || body.endTime)

    const teacherCode = String(body.Teacher_Code || body.TeacherCode || body.teacherCode || '').trim()
    if (!teacherCode) return errorResponse(res, 'Select a teacher', 400)

    const subject = String(body.Subject || body.subject || '').trim()
    if (!subject) return errorResponse(res, 'Subject is required', 400)

    const teacher = await resolveTeacher(instutionCode, teacherCode)
    const teacherName =
      String(body.Teacher_Name || body.TeacherName || '').trim() || teacher.Teacher_Name

    const doc = await ExtraClass.create({
      InstutionCode: instutionCode,
      ClassDate: dateParts.ClassDate,
      DateKey: dateParts.DateKey,
      StartTime: startTime,
      EndTime: endTime,
      Teacher_Code: teacher.Teacher_Code,
      Teacher_Name: teacherName,
      Teacher_Id: teacher.Teacher_Id,
      ClassCode: String(body.ClassCode || '').trim(),
      ClassName: String(body.ClassName || '').trim(),
      SectionCode: String(body.SectionCode || '').trim(),
      SectionName: String(body.SectionName || '').trim(),
      Subject: subject,
      Room: String(body.Room || body.Venue || '').trim(),
      Notes: String(body.Notes || body.notes || '').trim(),
      Status: ['Scheduled', 'Cancelled', 'Completed'].includes(String(body.Status || ''))
        ? String(body.Status)
        : 'Scheduled',
      CreatedBy: memberIdOf(req.user),
      CreatedByName: displayNameOf(req.user),
    })

    if (doc.Status === 'Scheduled') notifyExtraClassScheduled(doc).catch(() => {})

    return successResponse(res, toView(doc), 'Extra class scheduled', 201)
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to schedule extra class', 500)
  }
}

const update = async (req, res) => {
  try {
    if (!canSchedule(req.user)) {
      return errorResponse(res, 'Only authorized staff can edit extra classes', 403)
    }
    const instutionCode = schoolOf(req)
    if (!instutionCode) return errorResponse(res, 'Institution context not found', 401)

    const id = String(req.params.id || req.body.id || req.body.extraClassId || '').trim()
    if (!id) return errorResponse(res, 'Extra class id is required', 400)

    const existing = await ExtraClass.findOne({ _id: id, InstutionCode: instutionCode })
    if (!existing) return errorResponse(res, 'Extra class not found', 404)

    const body = req.body || {}

    if (body.ClassDate || body.Date || body.date) {
      const dateParts = parseClassDate(body.ClassDate || body.Date || body.date)
      if (!dateParts) return errorResponse(res, 'Choose a valid class date', 400)
      existing.ClassDate = dateParts.ClassDate
      existing.DateKey = dateParts.DateKey
    }

    if (body.StartTime || body.startTime) {
      const startTime = normalizeTime(body.StartTime || body.startTime)
      if (!startTime) return errorResponse(res, 'Start time must be HH:MM', 400)
      existing.StartTime = startTime
    }
    if (body.EndTime != null || body.endTime != null) {
      existing.EndTime = normalizeTime(body.EndTime || body.endTime)
    }

    if (body.Teacher_Code || body.TeacherCode || body.teacherCode) {
      const teacher = await resolveTeacher(
        instutionCode,
        body.Teacher_Code || body.TeacherCode || body.teacherCode
      )
      existing.Teacher_Code = teacher.Teacher_Code
      existing.Teacher_Id = teacher.Teacher_Id
      existing.Teacher_Name =
        String(body.Teacher_Name || body.TeacherName || '').trim() || teacher.Teacher_Name
    } else if (body.Teacher_Name || body.TeacherName) {
      existing.Teacher_Name = String(body.Teacher_Name || body.TeacherName).trim()
    }

    if (body.ClassCode != null) existing.ClassCode = String(body.ClassCode).trim()
    if (body.ClassName != null) existing.ClassName = String(body.ClassName).trim()
    if (body.SectionCode != null) existing.SectionCode = String(body.SectionCode).trim()
    if (body.SectionName != null) existing.SectionName = String(body.SectionName).trim()
    if (body.Subject != null) {
      const subject = String(body.Subject).trim()
      if (!subject) return errorResponse(res, 'Subject is required', 400)
      existing.Subject = subject
    }
    if (body.Room != null || body.Venue != null) {
      existing.Room = String(body.Room || body.Venue || '').trim()
    }
    if (body.Notes != null || body.notes != null) {
      existing.Notes = String(body.Notes || body.notes || '').trim()
    }
    if (body.Status && ['Scheduled', 'Cancelled', 'Completed'].includes(String(body.Status))) {
      existing.Status = String(body.Status)
    }

    existing.UpdatedBy = memberIdOf(req.user)
    await existing.save()

    if (existing.Status === 'Scheduled') notifyExtraClassScheduled(existing).catch(() => {})

    return successResponse(res, toView(existing), 'Extra class updated')
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to update extra class', 500)
  }
}

const destroy = async (req, res) => {
  try {
    if (!canSchedule(req.user)) {
      return errorResponse(res, 'Only authorized staff can delete extra classes', 403)
    }
    const instutionCode = schoolOf(req)
    if (!instutionCode) return errorResponse(res, 'Institution context not found', 401)

    const id = String(req.params.id || req.body.id || req.body.extraClassId || '').trim()
    if (!id) return errorResponse(res, 'Extra class id is required', 400)

    const row = await ExtraClass.findOneAndDelete({ _id: id, InstutionCode: instutionCode }).lean()
    if (!row) return errorResponse(res, 'Extra class not found', 404)

    return successResponse(res, toView(row), 'Extra class deleted')
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to delete extra class', 500)
  }
}

module.exports = {
  list,
  show,
  store,
  update,
  destroy,
  canSchedule,
  isTeacher,
}
