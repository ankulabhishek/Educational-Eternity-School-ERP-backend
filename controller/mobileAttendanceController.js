/**
 * Mobile-only daily class attendance APIs.
 * Does not modify existing /attendenceRecord handlers.
 * Daily sessions are stored with empty Subject (same convention as the web daily mark).
 */
const attendenceRecordModel = require('../models/attendenceRecordModel')
const classModel = require('../models/classModel')
const studentModel = require('../models/studentModel')
const { AcademicYear } = require('../models/academicYearModel')
const { resolveOwnStudentRegistration } = require('../utils/studentPortalAccess')
const { takeWhatsAppClick } = require('../utils/schoolFeatures')
const { sendAttendanceCountMessages } = require('../utils/whatsappNotices')
const { sendAttendanceCountAppNotices } = require('../utils/studentNotices')

const isPresent = (val) => {
  const v = String(val || '').toLowerCase()
  return v === 'present' || v === 'p'
}

const dateKey = (date) => {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const todayKey = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

const interpretations = (val) => {
  const raw = String(val || '').trim()
  if (!raw) return []
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (iso) return [new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]))]
  const parts = raw.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/)
  if (!parts) {
    const parsed = new Date(raw)
    if (Number.isNaN(parsed.getTime())) return []
    return [new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate())]
  }
  const first = Number(parts[1])
  const second = Number(parts[2])
  const year = Number(parts[3])
  const dates = []
  if (second >= 1 && second <= 12 && first >= 1 && first <= 31) dates.push(new Date(year, second - 1, first))
  if (first >= 1 && first <= 12 && second >= 1 && second <= 31) dates.push(new Date(year, first - 1, second))
  return dates.filter((date) => date.getFullYear() === year && date.getMonth() >= 0)
}

const tryParseDate = (val) => interpretations(val)[0] || null

const inRange = (stored, from, to) => interpretations(stored).some((date) => date >= from && date <= to)

const canonicalDate = (stored) => {
  const raw = String(stored || '').trim()
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10)
  const parsed = tryParseDate(stored)
  return parsed ? dateKey(parsed) : raw
}

const isDailyRecord = (record) => !String(record?.Subject || '').trim()

const normalizeRole = (user) =>
  String(user?.UserType || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')

const canManageAttendance = (user) => {
  const role = normalizeRole(user)
  return [
    'teacher',
    'mentor',
    'admin',
    'organisation',
    'organization',
    'management',
    'superadmin',
    'examinationstaff',
  ].includes(role)
}

const canViewOwnAttendance = (user) => normalizeRole(user) === 'student' || canManageAttendance(user)

const ok = (res, data, message = 'OK') =>
  res.status(200).json({ success: true, code: 200, message, data })

const fail = (res, status, message) =>
  res.status(status).json({ success: false, code: status, message })

const resolveAcademicYearMeta = async (req) => {
  const academicYearHeaderId = req.headers['x-academic-year-id']
  if (!academicYearHeaderId) return { academicYearId: null, academicYearName: '' }
  const yearDoc = await AcademicYear.findOne({
    _id: academicYearHeaderId,
    InstutionCode: req.user.InstutionCode,
    Status: true,
  }).lean()
  if (!yearDoc) return { academicYearId: null, academicYearName: '' }
  return { academicYearId: yearDoc._id.toString(), academicYearName: yearDoc.Year_Name || '' }
}

const resolveDateRange = (fromDate, toDate) => {
  const from = tryParseDate(fromDate)
  const to = tryParseDate(toDate)
  if (from && to) return { from, to }
  const today = tryParseDate(todayKey())
  const start = new Date(today.getFullYear(), today.getMonth(), 1)
  const end = new Date(today.getFullYear(), today.getMonth() + 1, 0)
  return { from: start, to: end }
}

const studentMatchQuery = (instutionCode, classCode, sectionCode) => {
  const query = { InstutionCode: instutionCode, Status: true }
  const and = []
  if (classCode) {
    and.push({ $or: [{ Class_Code: classCode }, { Class: classCode }] })
  }
  if (sectionCode) {
    and.push({ $or: [{ SectionCode: sectionCode }, { Section: sectionCode }] })
  }
  if (and.length) query.$and = and
  return query
}

const findDailySession = async ({ instutionId, classCode, sectionCode, date }) => {
  const records = await attendenceRecordModel
    .find({
      InstutionId: instutionId,
      Class_Code: classCode,
    })
    .lean()
  return (
    records.find(
      (record) =>
        isDailyRecord(record) &&
        canonicalDate(record.Date) === date &&
        String(record.SectionCode || '') === String(sectionCode || '')
    ) || null
  )
}

const sessionCounts = (attendence) => {
  const list = Array.isArray(attendence) ? attendence : []
  const present = list.filter((row) => isPresent(row.attendance)).length
  return { present, absent: list.length - present, total: list.length }
}

/** School + class-wise student counts and today's daily mark status. */
const dashboard = async (req, res) => {
  try {
    if (!canManageAttendance(req.user)) return fail(res, 403, 'You cannot view attendance dashboard')
    const instutionId = req.user.InstutionCode
    if (!instutionId) return fail(res, 401, 'Institution context not found')

    const date = canonicalDate(req.query.date || todayKey())
    const [students, classes, dailyRecords] = await Promise.all([
      studentModel
        .find({ InstutionCode: instutionId, Status: true })
        .select('First_Name Last_Name Registration_Number Class Class_Code Section SectionCode')
        .lean(),
      classModel.find({ InstutionCode: instutionId }).lean().catch(() => []),
      attendenceRecordModel.find({ InstutionId: instutionId }).lean(),
    ])

    const todaySessions = dailyRecords.filter(
      (record) => isDailyRecord(record) && canonicalDate(record.Date) === date
    )

    const classMap = new Map()
    for (const student of students) {
      const classCode = String(student.Class_Code || student.Class || '').trim() || 'Unassigned'
      const sectionCode = String(student.SectionCode || student.Section || '').trim()
      const key = `${classCode}||${sectionCode}`
      if (!classMap.has(key)) {
        const classDoc = classes.find(
          (c) => c.ClassCode === classCode || c.ClassName === classCode || c.ClassCode === student.Class_Code
        )
        classMap.set(key, {
          classCode,
          className: classDoc?.ClassName || student.Class || classCode,
          sectionCode,
          sectionName: student.Section || sectionCode || 'All',
          studentCount: 0,
          todayMarked: false,
          todayPresent: 0,
          todayAbsent: 0,
          sessionId: null,
        })
      }
      classMap.get(key).studentCount += 1
    }

    for (const session of todaySessions) {
      const key = `${String(session.Class_Code || '').trim()}||${String(session.SectionCode || '').trim()}`
      const counts = sessionCounts(session.Attendence)
      if (classMap.has(key)) {
        const row = classMap.get(key)
        row.todayMarked = true
        row.todayPresent = counts.present
        row.todayAbsent = counts.absent
        row.sessionId = session._id
      } else {
        classMap.set(key, {
          classCode: session.Class_Code || '',
          className: session.ClassName || session.Class_Code || '',
          sectionCode: session.SectionCode || '',
          sectionName: session.SectionName || session.SectionCode || '',
          studentCount: counts.total,
          todayMarked: true,
          todayPresent: counts.present,
          todayAbsent: counts.absent,
          sessionId: session._id,
        })
      }
    }

    const classWise = Array.from(classMap.values()).sort((a, b) =>
      `${a.className}${a.sectionName}`.localeCompare(`${b.className}${b.sectionName}`)
    )

    return ok(res, {
      date,
      schoolStudentCount: students.length,
      classCount: classWise.length,
      markedToday: classWise.filter((c) => c.todayMarked).length,
      classes: classWise,
    })
  } catch (error) {
    return fail(res, 500, error.message || 'Could not load attendance dashboard')
  }
}

/** Roster for a class/section with optional existing daily marks for a date. */
const roster = async (req, res) => {
  try {
    if (!canManageAttendance(req.user)) return fail(res, 403, 'You cannot view the class roster')
    const instutionId = req.user.InstutionCode
    const classCode = String(req.query.ClassCode || '').trim()
    const sectionCode = String(req.query.SectionCode || '').trim()
    const date = canonicalDate(req.query.date || todayKey())
    if (!classCode) return fail(res, 400, 'ClassCode is required')

    const students = await studentModel
      .find(studentMatchQuery(instutionId, classCode, sectionCode))
      .select('First_Name Last_Name Registration_Number Class Class_Code Section SectionCode')
      .lean()

    const session = await findDailySession({
      instutionId,
      classCode,
      sectionCode,
      date,
    })

    const saved = new Map()
    for (const row of session?.Attendence || []) {
      saved.set(String(row.StudentId || '').toLowerCase(), isPresent(row.attendance) ? 'Present' : 'Absent')
    }

    const rosterRows = students
      .map((student) => {
        const id = String(student.Registration_Number || '')
        const name = `${student.First_Name || ''} ${student.Last_Name || ''}`.trim()
        return {
          StudentId: id,
          StudentName: name,
          ClassCode: student.Class_Code || student.Class || classCode,
          SectionCode: student.SectionCode || student.Section || sectionCode,
          attendance: saved.get(id.toLowerCase()) || 'Present',
          marked: saved.has(id.toLowerCase()),
        }
      })
      .sort((a, b) => a.StudentName.localeCompare(b.StudentName))

    const counts = sessionCounts(rosterRows.map((r) => ({ attendance: r.attendance })))

    return ok(res, {
      date,
      classCode,
      sectionCode,
      sessionId: session?._id || null,
      alreadyMarked: Boolean(session),
      studentCount: rosterRows.length,
      presentCount: session ? sessionCounts(session.Attendence).present : counts.present,
      absentCount: session ? sessionCounts(session.Attendence).absent : 0,
      students: rosterRows,
    })
  } catch (error) {
    return fail(res, 500, error.message || 'Could not load roster')
  }
}

/** Save or update daily class attendance (Subject always empty). */
const markDaily = async (req, res) => {
  try {
    if (!canManageAttendance(req.user)) return fail(res, 403, 'You cannot mark attendance')
    const classCode = String(req.body.ClassCode || '').trim()
    const sectionCode = String(req.body.SectionCode || '').trim()
    if (!classCode) return fail(res, 400, 'ClassCode is required')

    const chosen = tryParseDate(req.body.Date)
    const date = chosen ? dateKey(chosen) : todayKey()
    const time = new Date().toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZone: 'Asia/Kolkata',
    })
    const { academicYearId, academicYearName } = await resolveAcademicYearMeta(req)
    const instutionId = req.body.InstutionId || req.user.InstutionCode
    const teacherId = req.body.TeacherId || req.user.MemberId || ''

    const marks = (Array.isArray(req.body.Attendance) ? req.body.Attendance : []).map((student) => ({
      StudentId: student.StudentId,
      StudentName: student.StudentName || '',
      attendance: student.attendance === 'Present' || student.attendance === 'P' ? 'Present' : 'Absent',
    }))
    if (!marks.length) return fail(res, 400, 'Attendance list is required')

    const existing = await findDailySession({
      instutionId,
      classCode,
      sectionCode,
      date,
    })

    const payload = {
      Class_Code: classCode,
      ClassName: req.body.ClassName || '',
      SectionCode: sectionCode,
      SectionName: req.body.SectionName || '',
      Attendence: marks,
      Subject: '',
      Subject_Teacher: teacherId,
      InstutionId: instutionId,
      Date: date,
      Time: time,
      AcademicYearId: academicYearId,
      AcademicYearName: academicYearName,
    }

    const saved = existing
      ? await attendenceRecordModel.findByIdAndUpdate(existing._id, { $set: payload }, { new: true })
      : await new attendenceRecordModel(payload).save()

    const counts = sessionCounts(marks)
    return ok(
      res,
      {
        sessionId: saved._id,
        date,
        updated: Boolean(existing),
        presentCount: counts.present,
        absentCount: counts.absent,
        total: counts.total,
      },
      existing ? 'Daily attendance updated' : 'Daily attendance saved'
    )
  } catch (error) {
    return fail(res, 500, error.message || 'Could not save daily attendance')
  }
}

/** Class daily attendance history (one row per day). */
const classHistory = async (req, res) => {
  try {
    if (!canManageAttendance(req.user)) return fail(res, 403, 'You cannot view class history')
    const instutionId = req.user.InstutionCode
    const classCode = String(req.query.ClassCode || '').trim()
    const sectionCode = String(req.query.SectionCode || '').trim()
    if (!classCode) return fail(res, 400, 'ClassCode is required')

    const { from, to } = resolveDateRange(req.query.fromDate, req.query.toDate)
    let records = await attendenceRecordModel
      .find({
        InstutionId: instutionId,
        Class_Code: classCode,
      })
      .lean()

    records = records.filter(
      (record) =>
        isDailyRecord(record) &&
        String(record.SectionCode || '') === sectionCode &&
        inRange(record.Date, from, to)
    )

    const sessions = records
      .map((record) => {
        const counts = sessionCounts(record.Attendence)
        return {
          id: record._id,
          date: canonicalDate(record.Date),
          time: record.Time || '',
          present: counts.present,
          absent: counts.absent,
          total: counts.total,
          percent: counts.total ? Math.round((counts.present * 1000) / counts.total) / 10 : 0,
          teacherId: record.Subject_Teacher || '',
        }
      })
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))

    const presentMarks = sessions.reduce((sum, s) => sum + s.present, 0)
    const totalMarks = sessions.reduce((sum, s) => sum + s.total, 0)

    return ok(res, {
      classCode,
      sectionCode,
      from: dateKey(from),
      to: dateKey(to),
      sessionCount: sessions.length,
      presentMarks,
      absentMarks: totalMarks - presentMarks,
      percent: totalMarks ? Math.round((presentMarks * 1000) / totalMarks) / 10 : 0,
      sessions,
    })
  } catch (error) {
    return fail(res, 500, error.message || 'Could not load class history')
  }
}

/** One daily session with full student present/absent list. */
const sessionDetail = async (req, res) => {
  try {
    if (!canManageAttendance(req.user)) return fail(res, 403, 'You cannot view this attendance session')
    const sessionId = String(req.query.sessionId || req.params.id || '').trim()
    if (!sessionId) return fail(res, 400, 'sessionId is required')

    const record = await attendenceRecordModel
      .findOne({
        _id: sessionId,
        InstutionId: req.user.InstutionCode,
      })
      .lean()

    if (!record) return fail(res, 404, 'Attendance session not found')
    if (!isDailyRecord(record)) return fail(res, 400, 'This is not a daily class attendance session')

    const students = (Array.isArray(record.Attendence) ? record.Attendence : [])
      .map((row) => ({
        StudentId: row.StudentId || '',
        StudentName: row.StudentName || '',
        attendance: isPresent(row.attendance) ? 'Present' : 'Absent',
      }))
      .sort((a, b) => {
        if (a.attendance !== b.attendance) return a.attendance === 'Absent' ? -1 : 1
        return String(a.StudentName).localeCompare(String(b.StudentName))
      })

    const counts = sessionCounts(record.Attendence)
    return ok(res, {
      sessionId: record._id,
      date: canonicalDate(record.Date),
      time: record.Time || '',
      classCode: record.Class_Code || '',
      className: record.ClassName || '',
      sectionCode: record.SectionCode || '',
      sectionName: record.SectionName || '',
      present: counts.present,
      absent: counts.absent,
      total: counts.total,
      percent: counts.total ? Math.round((counts.present * 1000) / counts.total) / 10 : 0,
      students,
    })
  } catch (error) {
    return fail(res, 500, error.message || 'Could not load session attendance')
  }
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const formatPeriodLabel = (from, to) => {
  const labelOne = (d) => `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()}`
  const a = dateKey(from)
  const b = dateKey(to)
  if (a === b) return labelOne(from)
  return `${labelOne(from)} – ${labelOne(to)}`
}

const flagOn = (value, fallback) => {
  if (value === undefined || value === null || value === '') return fallback
  return value === true || String(value).toLowerCase() === 'true' || value === 1 || value === '1'
}

const buildClassStudentCounts = async ({
  instutionId,
  classCode,
  sectionCode,
  from,
  to,
  registrationNumbers = [],
}) => {
  const students = await studentModel
    .find(studentMatchQuery(instutionId, classCode, sectionCode))
    .select('First_Name Last_Name Registration_Number Class Class_Code Section SectionCode')
    .lean()

  let records = await attendenceRecordModel
    .find({
      InstutionId: instutionId,
      Class_Code: classCode,
    })
    .lean()

  records = records.filter(
    (record) =>
      isDailyRecord(record) &&
      String(record.SectionCode || '') === sectionCode &&
      inRange(record.Date, from, to)
  )

  const totalClasses = records.length
  const allow = new Set(
    (registrationNumbers || []).map((id) => String(id || '').trim().toLowerCase()).filter(Boolean)
  )

  const rows = students
    .filter((student) => {
      if (!allow.size) return true
      return allow.has(String(student.Registration_Number || '').trim().toLowerCase())
    })
    .map((student) => {
      const reg = String(student.Registration_Number || '').toLowerCase()
      let present = 0
      let absent = 0
      for (const record of records) {
        const mark = (record.Attendence || []).find(
          (item) => String(item.StudentId || '').toLowerCase() === reg
        )
        if (!mark) {
          absent += 1
          continue
        }
        if (isPresent(mark.attendance)) present += 1
        else absent += 1
      }
      return {
        studentId: student.Registration_Number,
        studentName: `${student.First_Name || ''} ${student.Last_Name || ''}`.trim(),
        present,
        absent,
        totalClasses,
        percent: totalClasses ? Math.round((present * 1000) / totalClasses) / 10 : 0,
      }
    })
    .sort((a, b) => a.studentName.localeCompare(b.studentName))

  return {
    classCode,
    sectionCode,
    from: dateKey(from),
    to: dateKey(to),
    periodLabel: formatPeriodLabel(from, to),
    studentCount: rows.length,
    totalClasses,
    students: rows,
  }
}

/** Per-student present / absent / total for a class (daily sessions only). */
const classStudents = async (req, res) => {
  try {
    if (!canManageAttendance(req.user)) return fail(res, 403, 'You cannot view student attendance')
    const instutionId = req.user.InstutionCode
    const classCode = String(req.query.ClassCode || '').trim()
    const sectionCode = String(req.query.SectionCode || '').trim()
    if (!classCode) return fail(res, 400, 'ClassCode is required')

    const { from, to } = resolveDateRange(req.query.fromDate, req.query.toDate)
    const data = await buildClassStudentCounts({
      instutionId,
      classCode,
      sectionCode,
      from,
      to,
    })
    return ok(res, data)
  } catch (error) {
    return fail(res, 500, error.message || 'Could not load student attendance counts')
  }
}

/**
 * Notify students/parents of attendance counts via WhatsApp and/or in-app notice.
 * Body: ClassCode, SectionCode?, fromDate?, toDate?, registrationNumbers?, sendWhatsApp?, sendAppNotice?
 */
const notifyCounts = async (req, res) => {
  try {
    if (!canManageAttendance(req.user)) return fail(res, 403, 'You cannot send attendance notifications')
    const instutionId = req.user.InstutionCode
    const classCode = String(req.body.ClassCode || req.body.classCode || '').trim()
    const sectionCode = String(req.body.SectionCode || req.body.sectionCode || '').trim()
    if (!classCode) return fail(res, 400, 'ClassCode is required')

    const sendWhatsApp = flagOn(req.body.sendWhatsApp, true)
    const sendAppNotice = flagOn(req.body.sendAppNotice, true)
    if (!sendWhatsApp && !sendAppNotice) {
      return fail(res, 400, 'Choose WhatsApp, app notification, or both')
    }

    const { from, to } = resolveDateRange(req.body.fromDate, req.body.toDate)
    const registrationNumbers = Array.isArray(req.body.registrationNumbers)
      ? req.body.registrationNumbers
      : []

    const counts = await buildClassStudentCounts({
      instutionId,
      classCode,
      sectionCode,
      from,
      to,
      registrationNumbers,
    })

    if (!counts.students.length) {
      return fail(res, 400, 'No students found for this class')
    }

    const data = { whatsapp: null, app: null, warnings: [], periodLabel: counts.periodLabel }
    let whatsappBlocked = false

    if (sendWhatsApp) {
      const gate = await takeWhatsAppClick(req.user, 'whatsappStudentAttendance')
      if (!gate.ok) {
        whatsappBlocked = true
        data.warnings.push(gate.message)
        if (!sendAppNotice) {
          return res.status(403).json({
            success: false,
            code: gate.code,
            feature: 'whatsappStudentAttendance',
            message: gate.message,
          })
        }
      } else {
        data.whatsapp = await sendAttendanceCountMessages(instutionId, {
          periodLabel: counts.periodLabel,
          rows: counts.students,
        })
      }
    }

    if (sendAppNotice) {
      data.app = await sendAttendanceCountAppNotices(instutionId, {
        periodLabel: counts.periodLabel,
        rows: counts.students,
      })
    }

    const sent = Number(data.whatsapp?.sent || 0) + Number(data.app?.sent || 0)
    const skipped = Number(data.whatsapp?.skipped || 0) + Number(data.app?.skipped || 0)
    const failed = Number(data.whatsapp?.failed || 0) + Number(data.app?.failed || 0)
    const parts = []
    if (sendWhatsApp && !whatsappBlocked) parts.push(`WhatsApp ${data.whatsapp?.sent || 0}`)
    if (sendAppNotice) parts.push(`App ${data.app?.sent || 0}`)
    let message = `Sent ${sent} (${parts.join(', ') || 'none'}). Skipped ${skipped}. Failed ${failed}.`
    if (data.warnings.length) message += ` Note: ${data.warnings.join('; ')}.`

    return ok(res, data, message)
  } catch (error) {
    return fail(res, 500, error.message || 'Could not send attendance notifications')
  }
}

/** One student's daily attendance history + present/absent/total. */
const studentHistory = async (req, res) => {
  try {
    if (!canViewOwnAttendance(req.user)) return fail(res, 403, 'You cannot view student history')
    const instutionId = req.user.InstutionCode
    const resolved = resolveOwnStudentRegistration(req, req.query.StudentId || req.query.RegistrationNumber)
    if (resolved.error) return fail(res, resolved.error.status, resolved.error.message)
    const studentId = resolved.registrationNumber
    if (!studentId) return fail(res, 400, 'StudentId is required')

    const { from, to } = resolveDateRange(req.query.fromDate, req.query.toDate)
    let records = await attendenceRecordModel.find({ InstutionId: instutionId }).sort({ Date: -1 }).lean()
    records = records.filter((record) => isDailyRecord(record) && inRange(record.Date, from, to))

    const sid = studentId.toLowerCase()
    const history = []
    let present = 0
    let absent = 0

    for (const record of records) {
      const mark = (record.Attendence || []).find(
        (item) => String(item.StudentId || '').toLowerCase() === sid
      )
      if (!mark) continue
      const status = isPresent(mark.attendance) ? 'Present' : 'Absent'
      if (status === 'Present') present += 1
      else absent += 1
      history.push({
        id: record._id,
        date: canonicalDate(record.Date),
        time: record.Time || '',
        classCode: record.Class_Code || '',
        className: record.ClassName || '',
        sectionCode: record.SectionCode || '',
        sectionName: record.SectionName || '',
        attendance: status,
      })
    }

    history.sort((a, b) => String(b.date).localeCompare(String(a.date)))

    const student = await studentModel
      .findOne({
        Registration_Number: studentId,
        InstutionCode: instutionId,
      })
      .select('First_Name Last_Name Registration_Number Class Class_Code Section SectionCode')
      .lean()

    const totalClasses = present + absent
    return ok(res, {
      student: student
        ? {
            studentId: student.Registration_Number,
            studentName: `${student.First_Name || ''} ${student.Last_Name || ''}`.trim(),
            classCode: student.Class_Code || student.Class || '',
            sectionCode: student.SectionCode || student.Section || '',
          }
        : { studentId, studentName: '' },
      from: dateKey(from),
      to: dateKey(to),
      present,
      absent,
      totalClasses,
      percent: totalClasses ? Math.round((present * 1000) / totalClasses) / 10 : 0,
      records: history,
    })
  } catch (error) {
    return fail(res, 500, error.message || 'Could not load student history')
  }
}

module.exports = {
  dashboard,
  roster,
  markDaily,
  classHistory,
  sessionDetail,
  classStudents,
  notifyCounts,
  studentHistory,
}
