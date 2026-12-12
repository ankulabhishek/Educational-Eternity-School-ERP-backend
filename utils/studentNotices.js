const announcementModel = require('../models/announcementModel')
const Student = require('../models/studentModel')
const FeeStructure = require('../models/feeStructureModel')
const FeePayment = require('../models/feePaymentModel')
const Class = require('../models/classModel')
const Timetable = require('../models/timetableModel')
const ClassSchedule = require('../models/classScheduleNewModel')
const { logger } = require('./logger')
const {
  findFeeStructureFromList,
  structureForStudent,
  stampStudentsWithRouteFees,
  computeStudentTotalPayable,
  currentMonthKey,
  formatMonthLabel,
} = require('./feeHeads')

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const rupee = (value) => {
  const amount = Number(value)
  const rounded = Number.isFinite(amount) ? Math.round(amount) : 0
  return `₹${rounded.toLocaleString('en-IN')}`
}

const personName = (row) => `${row?.First_Name || ''} ${row?.Last_Name || ''}`.trim() || 'Student'

const ordinal = (day) => {
  const teen = day % 100
  if (teen >= 11 && teen <= 13) return `${day}th`
  const ending = ['th', 'st', 'nd', 'rd']
  return `${day}${ending[day % 10] || 'th'}`
}

const formatNoticeDate = (value) => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const year = value.getUTCFullYear()
    const month = value.getUTCMonth() + 1
    const day = value.getUTCDate()
    return `${ordinal(day)} ${MONTHS[month - 1]} ${year}`
  }
  const raw = String(value || '').trim()
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!iso) return raw || 'Not set'
  const year = Number(iso[1])
  const month = Number(iso[2])
  const day = Number(iso[3])
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return raw || 'Not set'
  return `${ordinal(day)} ${MONTHS[month - 1]} ${year}`
}

const tally = (results) => {
  const summary = { sent: 0, skipped: 0, failed: 0, failures: [], skips: [] }
  results.forEach((result) => {
    if (result?.skipped) {
      summary.skipped += 1
      if (summary.skips.length < 8 && result.reason) {
        summary.skips.push({ name: result?.name || '', reason: result.reason })
      }
    } else if (result?.ok) {
      summary.sent += 1
    } else {
      summary.failed += 1
      if (summary.failures.length < 8) {
        summary.failures.push({
          name: result?.name || '',
          error: result?.error || 'Not sent',
        })
      }
    }
  })
  return summary
}

/**
 * Creates a student-targeted in-app notice for a fee payment.
 * Failures are logged and never thrown so payment save is not blocked.
 */
const notifyStudentFeePayment = async ({
  instutionCode,
  registrationNumber,
  studentName = '',
  amount = 0,
  pending = 0,
  paymentMode = '',
  paymentId = '',
  month = '',
  feeType = '',
  className = '',
  concession = 0,
  scholarship = 0,
  throwOnError = false,
} = {}) => {
  const school = String(instutionCode || '').trim()
  const reg = String(registrationNumber || '').trim()
  if (!school || !reg) {
    if (throwOnError) {
      const error = new Error('Student registration number is required')
      error.status = 400
      throw error
    }
    return null
  }

  const paid = Number(amount) || 0
  const left = Number(pending) || 0
  const concessionAmt = Number(concession) || 0
  const scholarshipAmt = Number(scholarship) || 0
  const mode = String(paymentMode || '').trim() || 'Cash'
  const who = String(studentName || '').trim() || 'Student'
  const typeLabel = String(feeType || '').trim()
  const classLabel = String(className || '').trim()
  const monthRaw = String(month || '').trim()
  let monthLabel = monthRaw
  const monthMatch = monthRaw.match(/^(\d{4})-(\d{2})$/)
  if (monthMatch) {
    const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    const mi = Number(monthMatch[2]) - 1
    if (mi >= 0 && mi < 12) monthLabel = `${names[mi]} ${monthMatch[1]}`
  }

  const lines = [
    `${who}, we received your fee payment of ${rupee(paid)} via ${mode}.`,
    typeLabel ? `Fee: ${typeLabel}.` : '',
    classLabel ? `Class: ${classLabel}.` : '',
    monthLabel ? `Period: ${monthLabel}.` : '',
    concessionAmt > 0.009 ? `Concession: ${rupee(concessionAmt)}.` : '',
    scholarshipAmt > 0.009 ? `Scholarship: ${rupee(scholarshipAmt)}.` : '',
    left > 0.009
      ? `${rupee(left)} is still pending and will show on the next bill.`
      : 'Your selected dues are cleared for now.',
  ].filter(Boolean)

  try {
    const notice = await announcementModel.create({
      InstutionId: school,
      Subject: left > 0.009 ? 'Partial fee payment received' : 'Fee payment received',
      Announcement: lines.join(' '),
      Date: new Date().toLocaleDateString(),
      UserType: 'Student',
      AnnouncementType: 'text',
      RegistrationNumber: reg,
      Kind: 'fee_payment',
      RelatedPaymentId: String(paymentId || ''),
    })
    return notice
  } catch (error) {
    logger?.warn?.('student fee notice failed', { error: error.message, school, reg }) ||
      console.warn('student fee notice failed', error.message)
    if (throwOnError) {
      const err = new Error(error.message || 'Could not create the app notification')
      err.status = 500
      throw err
    }
    return null
  }
}

/**
 * In-app fee demand notices for students with outstanding dues.
 * Mirrors WhatsApp fee-demand targeting (class / selected regs / whole school).
 */
const sendFeeDemandAppNotices = async (
  instutionCode,
  { className = '', dueDate = '', month = '', registrationNumbers = [] } = {}
) => {
  const school = String(instutionCode || '').trim()
  if (!school) return { sent: 0, skipped: 0, failed: 0, failures: [] }

  const dueLabel = formatNoticeDate(dueDate)
  if (dueLabel === 'Not set') {
    const error = new Error('Choose the date by which the fee should be paid')
    error.status = 400
    throw error
  }

  const feeMonth = String(month || currentMonthKey()).trim()
  const monthLabelText = formatMonthLabel(feeMonth) || feeMonth
  const filter = { InstutionCode: school, Status: true }
  if (className) filter.Class = className
  const students = await Student.find(filter)
    .select('First_Name Last_Name Class Section Registration_Number OutstandingAmount AdvanceFeeCredit UsesTransport TransportMonthlyFee')
    .lean()
  await stampStudentsWithRouteFees(school, students)
  const structures = await FeeStructure.find({ InstutionId: school }).lean()
  const regs = students.map((student) => String(student.Registration_Number || '').trim()).filter(Boolean)
  const payments = regs.length
    ? await FeePayment.find({ InstutionId: school, StudentId: { $in: regs } }).lean()
    : []
  const byReg = new Map()
  payments.forEach((payment) => {
    const id = String(payment.StudentId || '').trim()
    if (!byReg.has(id)) byReg.set(id, [])
    byReg.get(id).push(payment)
  })

  const allow = new Set((registrationNumbers || []).map((id) => String(id || '').trim()).filter(Boolean))
  const targets = allow.size
    ? students.filter((student) => allow.has(String(student.Registration_Number || '').trim()))
    : students
  const results = []

  for (const student of targets) {
    const reg = String(student.Registration_Number || '').trim()
    const name = personName(student)
    if (!reg) {
      results.push({ skipped: true, name, reason: 'Missing registration number' })
      continue
    }
    const structure = structureForStudent(
      findFeeStructureFromList(structures, student.Class, student.Section || ''),
      student
    )
    const payable = computeStudentTotalPayable(structure, byReg.get(reg) || [], {
      month: feeMonth,
      storedOutstanding: student.OutstandingAmount,
      advanceCredit: student.AdvanceFeeCredit,
    })
    if (!(payable.outstanding > 0)) {
      results.push({ skipped: true, name, reason: 'No fee due' })
      continue
    }

    const lines = [
      `${name}, fee reminder for ${monthLabelText}.`,
      `This month: ${rupee(payable.currentMonthDue)}.`,
      payable.arrears > 0.009 ? `Previous pending: ${rupee(payable.arrears)}.` : '',
      `Total due: ${rupee(payable.outstanding)}.`,
      `Please pay by ${dueLabel}.`,
    ].filter(Boolean)

    try {
      await announcementModel.create({
        InstutionId: school,
        Subject: 'Fee payment reminder',
        Announcement: lines.join(' '),
        Date: new Date().toLocaleDateString(),
        UserType: 'Student',
        AnnouncementType: 'text',
        RegistrationNumber: reg,
        Kind: 'fee_demand',
      })
      results.push({ ok: true, name })
    } catch (error) {
      logger?.warn?.('student fee demand notice failed', { error: error.message, school, reg }) ||
        console.warn('student fee demand notice failed', error.message)
      results.push({ ok: false, name, error: error.message || 'Could not create notice' })
    }
  }

  return tally(results)
}

/**
 * In-app attendance count notices for selected students.
 * rows: [{ studentId, studentName, present, absent, totalClasses, percent }]
 */
const sendAttendanceCountAppNotices = async (
  instutionCode,
  { periodLabel = '', rows = [] } = {}
) => {
  const school = String(instutionCode || '').trim()
  if (!school) return { sent: 0, skipped: 0, failed: 0, failures: [], skips: [] }

  const period = String(periodLabel || '').trim() || 'this period'
  const results = []

  for (const row of rows) {
    const reg = String(row.studentId || row.Registration_Number || '').trim()
    const name = String(row.studentName || row.name || '').trim() || 'Student'
    const total = Number(row.totalClasses || row.total || 0)
    const present = Number(row.present || 0)
    const absent = Number(row.absent || 0)
    const percent = row.percent != null
      ? Number(row.percent)
      : total
        ? Math.round((present * 1000) / total) / 10
        : 0

    if (!reg) {
      results.push({ skipped: true, name, reason: 'Missing registration number' })
      continue
    }
    if (!(total > 0)) {
      results.push({ skipped: true, name, reason: 'No attendance in this period' })
      continue
    }

    const lines = [
      `${name}, attendance summary for ${period}.`,
      `Present: ${present}. Absent: ${absent}. Total classes: ${total}.`,
      `Overall: ${percent}%.`,
    ]

    try {
      await announcementModel.create({
        InstutionId: school,
        Subject: 'Attendance summary',
        Announcement: lines.join(' '),
        Date: new Date().toLocaleDateString(),
        UserType: 'Student',
        AnnouncementType: 'text',
        RegistrationNumber: reg,
        Kind: 'attendance_summary',
      })
      results.push({ ok: true, name })
    } catch (error) {
      logger?.warn?.('student attendance notice failed', { error: error.message, school, reg }) ||
        console.warn('student attendance notice failed', error.message)
      results.push({ ok: false, name, error: error.message || 'Could not create notice' })
    }
  }

  return tally(results)
}

/**
 * In-app exam schedule notices for students in a class (optional section).
 * papers: [{ Subject, ExamDate, StartTime, EndTime, Venue }]
 */
const sendExamScheduleAppNotices = async (
  instutionCode,
  {
    classCode = '',
    className = '',
    sectionCode = '',
    sectionName = '',
    examName = '',
    examType = '',
    papers = [],
    registrationNumbers = [],
  } = {}
) => {
  const school = String(instutionCode || '').trim()
  const code = String(classCode || '').trim()
  const name = String(className || '').trim()
  const exam = String(examName || '').trim() || String(examType || '').trim() || 'Exam'
  if (!school || (!code && !name)) {
    return { sent: 0, skipped: 0, failed: 0, failures: [], skips: [] }
  }

  const classValues = [code, name].filter(Boolean)
  const studentQuery = {
    InstutionCode: school,
    Status: true,
    $or: [
      { Class_Code: { $in: classValues } },
      { Class: { $in: classValues } },
    ],
  }

  let students = await Student.find(studentQuery)
    .select('First_Name Last_Name Registration_Number Class Class_Code Section SectionCode')
    .lean()

  const sectionValues = [sectionCode, sectionName]
    .map((value) => String(value || '').trim().toLowerCase())
    .filter(Boolean)
  if (sectionValues.length) {
    students = students.filter((student) => {
      const studentSection = String(student.SectionCode || student.Section || '')
        .trim()
        .toLowerCase()
      return !studentSection || sectionValues.includes(studentSection)
    })
  }

  const allow = new Set((registrationNumbers || []).map((id) => String(id || '').trim()).filter(Boolean))
  if (allow.size) {
    students = students.filter((student) => allow.has(String(student.Registration_Number || '').trim()))
  }

  const sortedPapers = [...(Array.isArray(papers) ? papers : [])].sort((a, b) => {
    const byDate = String(a?.ExamDate || '').localeCompare(String(b?.ExamDate || ''))
    if (byDate !== 0) return byDate
    return String(a?.StartTime || '').localeCompare(String(b?.StartTime || ''))
  })

  const paperLines = sortedPapers
    .map((paper) => {
      const subject = String(paper?.Subject || '').trim()
      if (!subject) return ''
      const when = formatNoticeDate(paper?.ExamDate)
      const start = String(paper?.StartTime || '').trim()
      const end = String(paper?.EndTime || '').trim()
      const time = start ? (end ? `${start}–${end}` : start) : ''
      const venue = String(paper?.Venue || '').trim()
      return [subject, when, time, venue ? `at ${venue}` : ''].filter(Boolean).join(' · ')
    })
    .filter(Boolean)

  const classLabel = name || code
  const sectionLabel = String(sectionName || sectionCode || '').trim()
  const results = []

  for (const student of students) {
    const reg = String(student.Registration_Number || '').trim()
    const studentName = personName(student)
    if (!reg) {
      results.push({ skipped: true, name: studentName, reason: 'Missing registration number' })
      continue
    }

    const lines = [
      `${studentName}, exam schedule for ${exam}${examType && examType !== exam ? ` (${examType})` : ''}.`,
      `Class: ${classLabel}${sectionLabel ? ` · ${sectionLabel}` : ''}.`,
      paperLines.length ? `Papers: ${paperLines.join('; ')}.` : 'Check the app for subject dates and timings.',
    ]

    try {
      await announcementModel.create({
        InstutionId: school,
        Subject: `Exam: ${exam}`,
        Announcement: lines.join(' '),
        Date: new Date().toLocaleDateString(),
        UserType: 'Student',
        AnnouncementType: 'text',
        RegistrationNumber: reg,
        Kind: 'exam_schedule',
      })
      results.push({ ok: true, name: studentName })
    } catch (error) {
      logger?.warn?.('student exam notice failed', { error: error.message, school, reg }) ||
        console.warn('student exam notice failed', error.message)
      results.push({ ok: false, name: studentName, error: error.message || 'Could not create notice' })
    }
  }

  return tally(results)
}

const createNotice = async (fields) => {
  const school = String(fields.InstutionId || '').trim()
  const subject = String(fields.Subject || '').trim()
  if (!school || !subject) return null
  return announcementModel.create({
    Date: new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }),
    AnnouncementType: 'text',
    RegistrationNumber: '',
    MemberId: '',
    Kind: '',
    ReminderKey: '',
    RelatedPaymentId: '',
    ...fields,
    InstutionId: school,
    Subject: subject,
    Announcement: String(fields.Announcement || '').trim(),
    UserType: fields.UserType || 'All',
  })
}

const safeNotice = async (label, work) => {
  try {
    return await work()
  } catch (error) {
    logger?.warn?.(label, { error: error.message }) || console.warn(label, error.message)
    return null
  }
}

const monthText = (value) => formatMonthLabel(value) || String(value || '').trim()

const collectTeacherCodes = async (school, classCode, className) => {
  const codes = new Map()
  const add = (code, name) => {
    const id = String(code || '').trim()
    if (!id || codes.has(id)) return
    codes.set(id, String(name || '').trim() || 'Teacher')
  }
  const classValues = [classCode, className].map((value) => String(value || '').trim()).filter(Boolean)
  if (!school || !classValues.length) return codes

  const classDoc = await Class.findOne({
    InstutionCode: school,
    $or: [{ ClassCode: { $in: classValues } }, { ClassName: { $in: classValues } }],
  })
    .select('ClassTeacher_Code ClassTeacher_Name Subject_List_Teacher_Code')
    .lean()
  if (classDoc) {
    add(classDoc.ClassTeacher_Code, classDoc.ClassTeacher_Name)
    ;(classDoc.Subject_List_Teacher_Code || []).forEach((row) => add(row?.Teacher_Code, row?.Teacher_Name))
  }

  const classMatch = {
    InstutionCode: school,
    $or: [{ ClassCode: { $in: classValues } }, { ClassName: { $in: classValues } }],
  }
  const [timetable, schedules] = await Promise.all([
    Timetable.find({ ...classMatch, Status: true }).select('Teacher_Code Teacher_Name').lean(),
    ClassSchedule.find({ ...classMatch, Status: true }).select('Teacher_Code Teacher_Name').lean(),
  ])
  ;[...timetable, ...schedules].forEach((row) => add(row.Teacher_Code, row.Teacher_Name))
  return codes
}

/** In-app notice when a teacher's salary is paid. */
const notifyTeacherSalary = async ({
  instutionCode,
  memberId,
  teacherName = '',
  amount = 0,
  month = '',
  paymentMode = '',
  balance = 0,
} = {}) => {
  const school = String(instutionCode || '').trim()
  const staff = String(memberId || '').trim()
  if (!school || !staff) return null
  const who = String(teacherName || '').trim() || 'Teacher'
  const period = monthText(month)
  const mode = String(paymentMode || '').trim()
  const left = Number(balance) || 0
  const lines = [
    `${who}, your salary of ${rupee(amount)} has been paid${period ? ` for ${period}` : ''}.`,
    mode ? `Paid via ${mode}.` : '',
    left > 0.009 ? `${rupee(left)} is still due for this month.` : 'This month is fully paid.',
  ].filter(Boolean)
  return safeNotice('teacher salary notice failed', () =>
    createNotice({
      InstutionId: school,
      Subject: 'Salary paid',
      Announcement: lines.join(' '),
      UserType: 'Teacher',
      MemberId: staff,
      Kind: 'salary_payment',
    })
  )
}

/** Students of the class, plus the class teacher and subject teachers. */
const notifyExamScheduleApp = async ({
  instutionCode,
  classCode = '',
  className = '',
  sectionCode = '',
  sectionName = '',
  examName = '',
  examType = '',
  papers = [],
} = {}) => {
  const school = String(instutionCode || '').trim()
  const students = await sendExamScheduleAppNotices(school, {
    classCode,
    className,
    sectionCode,
    sectionName,
    examName,
    examType,
    papers,
  })
  const exam = String(examName || '').trim() || String(examType || '').trim() || 'Exam'
  const teachers = await collectTeacherCodes(school, classCode, className)
  const paperLines = [...(Array.isArray(papers) ? papers : [])]
    .map((paper) => {
      const subject = String(paper?.Subject || '').trim()
      if (!subject) return ''
      const when = formatNoticeDate(paper?.ExamDate)
      const start = String(paper?.StartTime || '').trim()
      const end = String(paper?.EndTime || '').trim()
      const time = start ? (end ? `${start}–${end}` : start) : ''
      return [subject, when, time].filter(Boolean).join(' · ')
    })
    .filter(Boolean)
  const where = [className || classCode, sectionName || sectionCode].filter(Boolean).join(' · ')
  let teacherSent = 0
  for (const [memberId, name] of teachers) {
    const lines = [
      `${name}, exam schedule for ${exam}${examType && examType !== exam ? ` (${examType})` : ''}.`,
      where ? `Class: ${where}.` : '',
      paperLines.length ? `Papers: ${paperLines.join('; ')}.` : 'Check the app for subject dates and timings.',
    ].filter(Boolean)
    const saved = await safeNotice('teacher exam schedule notice failed', () =>
      createNotice({
        InstutionId: school,
        Subject: `Exam: ${exam}`,
        Announcement: lines.join(' '),
        UserType: 'Teacher',
        MemberId: memberId,
        Kind: 'exam_schedule',
      })
    )
    if (saved) teacherSent += 1
  }
  return { students, teachers: teacherSent }
}

/** Student leave decision (approved or rejected). */
const notifyStudentLeave = async ({
  instutionCode,
  registrationNumber,
  studentName = '',
  status = '',
  from = '',
  to = '',
  remark = '',
} = {}) => {
  const school = String(instutionCode || '').trim()
  const reg = String(registrationNumber || '').trim()
  if (!school || !reg) return null
  const who = String(studentName || '').trim() || 'Student'
  const approved = String(status || '').toLowerCase() === 'approved'
  const start = formatNoticeDate(from)
  const end = formatNoticeDate(to)
  const span = start && end && start !== end ? `${start} to ${end}` : start || end
  const note = String(remark || '').trim()
  const lines = [
    approved
      ? `${who}, your leave${span ? ` for ${span}` : ''} is approved.`
      : `${who}, your leave${span ? ` for ${span}` : ''} was not approved.`,
    note ? `Remark: ${note}.` : '',
  ].filter(Boolean)
  return safeNotice('student leave notice failed', () =>
    createNotice({
      InstutionId: school,
      Subject: approved ? 'Leave approved' : 'Leave not approved',
      Announcement: lines.join(' '),
      UserType: 'Student',
      RegistrationNumber: reg,
      Kind: 'student_leave',
    })
  )
}

/** One notice per generated demand slip. Same student and month is not repeated the same day. */
const notifyFeeDemandSlips = async (instutionCode, slips = []) => {
  const school = String(instutionCode || '').trim()
  if (!school) return { sent: 0, skipped: 0 }
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
  let sent = 0
  let skipped = 0
  for (const slip of slips) {
    const reg = String(slip?.student?.id || '').trim()
    const name = String(slip?.student?.name || '').trim() || 'Student'
    const month = String(slip?.month || '').trim()
    if (!reg) {
      skipped += 1
      continue
    }
    const reminderKey = ['fee_demand_slip', school, reg, month, today].join(':')
    const existing = await announcementModel.findOne({ ReminderKey: reminderKey }).select('_id').lean()
    if (existing) {
      skipped += 1
      continue
    }
    const due = Number(slip?.totalPayable) || 0
    const period = slip?.monthLabel || monthText(month)
    const lines = [
      `${name}, your fee demand slip${period ? ` for ${period}` : ''} is ready.`,
      `Amount due: ${rupee(due)}.`,
      Number(slip?.previousPending) > 0.009 ? `Previous pending: ${rupee(slip.previousPending)}.` : '',
      Number(slip?.currentMonthDue) > 0.009 ? `This month: ${rupee(slip.currentMonthDue)}.` : '',
    ].filter(Boolean)
    const saved = await safeNotice('fee demand slip notice failed', () =>
      createNotice({
        InstutionId: school,
        Subject: 'Fee demand slip',
        Announcement: lines.join(' '),
        UserType: 'Student',
        RegistrationNumber: reg,
        Kind: 'fee_demand_slip',
        ReminderKey: reminderKey,
      })
    )
    if (saved) sent += 1
    else skipped += 1
  }
  return { sent, skipped }
}

/** Extra class just scheduled: tell that teacher now. The 10-minute reminder is separate. */
const notifyExtraClassScheduled = async (row = {}) => {
  const school = String(row.InstutionCode || '').trim()
  const memberId = String(row.Teacher_Code || '').trim()
  if (!school || !memberId || String(row.Status || 'Scheduled') !== 'Scheduled') return null
  const who = String(row.Teacher_Name || '').trim() || 'Teacher'
  const where = [row.ClassName || row.ClassCode, row.SectionName || row.SectionCode].filter(Boolean).join(' · ')
  const when = row.DateKey ? formatNoticeDate(row.DateKey) : ''
  const end = String(row.EndTime || '').trim()
  const lines = [
    `${who}, an extra class is scheduled for you.`,
    [row.Subject, where].filter(Boolean).join(' · '),
    [when, row.StartTime ? `${row.StartTime}${end ? ` – ${end}` : ''}` : ''].filter(Boolean).join(' · '),
    row.Room ? `Room ${row.Room}` : '',
    row.Notes ? row.Notes : '',
  ].filter(Boolean)
  return safeNotice('extra class schedule notice failed', () =>
    createNotice({
      InstutionId: school,
      Subject: `Extra class scheduled · ${row.Subject || 'Class'}`,
      Announcement: lines.join(' '),
      UserType: 'Teacher',
      MemberId: memberId,
      Kind: 'extra_class_scheduled',
    })
  )
}

/** Published report cards: each student, and the teachers of those classes. */
const notifyPublishedResults = async ({ instutionCode, sheets = [] } = {}) => {
  const school = String(instutionCode || '').trim()
  if (!school || !sheets.length) return { students: 0, teachers: 0 }
  let students = 0
  const classes = new Map()
  for (const sheet of sheets) {
    const reg = String(sheet.Student_Id || '').trim()
    const name = String(sheet.Student_Name || '').trim() || 'Student'
    const className = String(sheet.Class || '').trim()
    const exam = String(sheet.Exam_type || sheet.ExamType || '').trim() || 'Exam'
    if (className) {
      if (!classes.has(className)) classes.set(className, new Set())
      classes.get(className).add(exam)
    }
    if (!reg) continue
    const bits = []
    if (sheet.Result) bits.push(`Result: ${sheet.Result}.`)
    if (sheet.Percentage) bits.push(`Percentage: ${sheet.Percentage}%.`)
    if (sheet.Grade) bits.push(`Grade: ${sheet.Grade}.`)
    const lines = [
      `${name}, your ${exam} result${className ? ` for ${className}` : ''} is published.`,
      bits.join(' '),
      'Open the app to see your marks.',
    ].filter(Boolean)
    const saved = await safeNotice('exam result student notice failed', () =>
      createNotice({
        InstutionId: school,
        Subject: `Result published · ${exam}`,
        Announcement: lines.join(' '),
        UserType: 'Student',
        RegistrationNumber: reg,
        Kind: 'exam_result',
      })
    )
    if (saved) students += 1
  }

  let teachers = 0
  const seen = new Set()
  for (const [className, exams] of classes) {
    const staff = await collectTeacherCodes(school, '', className)
    const examLabel = [...exams].join(', ') || 'Exam'
    for (const [memberId, name] of staff) {
      const key = `${memberId}:${className}:${examLabel}`
      if (seen.has(key)) continue
      seen.add(key)
      const saved = await safeNotice('exam result teacher notice failed', () =>
        createNotice({
          InstutionId: school,
          Subject: `Results published · ${className}`,
          Announcement: `${name}, ${examLabel} results for ${className} are published. Students can see their marks in the app.`,
          UserType: 'Teacher',
          MemberId: memberId,
          Kind: 'exam_result',
        })
      )
      if (saved) teachers += 1
    }
  }
  return { students, teachers }
}

module.exports = {
  notifyStudentFeePayment,
  sendFeeDemandAppNotices,
  sendAttendanceCountAppNotices,
  sendExamScheduleAppNotices,
  notifyTeacherSalary,
  notifyExamScheduleApp,
  notifyStudentLeave,
  notifyFeeDemandSlips,
  notifyExtraClassScheduled,
  notifyPublishedResults,
}
