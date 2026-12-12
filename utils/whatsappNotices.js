const Student = require('../models/studentModel')
const Teacher = require('../models/teacherModel')
const FeeStructure = require('../models/feeStructureModel')
const FeePayment = require('../models/feePaymentModel')
const Institution = require('../models/InstutionModel')
const AttendenceRecord = require('../models/attendenceRecordModel')
const SchoolLeave = require('../models/schoolLeaveModel')
const TeacherAttendance = require('../models/teacherAttendanceModel')
const { WHATSAPP_TEMPLATES } = require('./whatsappTemplates')
const { sendTemplate } = require('./whatsapp')
const { logger } = require('./logger')
const {
  findFeeStructureFromList,
  structureForStudent,
  stampStudentsWithRouteFees,
  computeStudentTotalPayable,
  formatMonthLabel,
  currentMonthKey,
} = require('./feeHeads')

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const personName = (row, first = 'First_Name', last = 'Last_Name') =>
  `${row?.[first] || ''} ${row?.[last] || ''}`.trim() || 'Student'

const schoolNameOf = async (code) => {
  const school = await Institution.findOne({ Instution_Id: code }).select('Instution_Name').lean()
  return String(school?.Instution_Name || '').trim() || 'the school'
}

const rupee = (value) => {
  const amount = Number(value)
  const rounded = Number.isFinite(amount) ? Math.round(amount) : 0
  return rounded.toLocaleString('en-IN')
}

const ordinal = (day) => {
  const teen = day % 100
  if (teen >= 11 && teen <= 13) return `${day}th`
  const ending = ['th', 'st', 'nd', 'rd']
  return `${day}${ending[day % 10] || 'th'}`
}

const formatNoticeDate = (value) => {
  const raw = String(value || '').trim()
  let year
  let month
  let day
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/)
  const local = raw.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/)
  if (iso) {
    year = Number(iso[1])
    month = Number(iso[2])
    day = Number(iso[3])
  } else if (local) {
    year = Number(local[3])
    day = Number(local[1])
    month = Number(local[2])
  } else if (value instanceof Date || raw) {
    const date = value instanceof Date ? value : new Date(value)
    if (!Number.isNaN(date.getTime())) {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kolkata',
        day: 'numeric',
        month: 'numeric',
        year: 'numeric',
      }).formatToParts(date)
      const read = (type) => Number(parts.find((part) => part.type === type)?.value)
      day = read('day')
      month = read('month')
      year = read('year')
    }
  }
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return raw || 'Not set'
  return `${ordinal(day)} ${MONTHS[month - 1]} ${year}`
}

const attendancePercent = (present, total) => {
  if (!total) return '0'
  const value = Math.round((present / total) * 1000) / 10
  return Number.isInteger(value) ? String(value) : String(value)
}

const tally = (results) => {
  const summary = { sent: 0, skipped: 0, failed: 0, failures: [], skips: [], deliveries: [] }
  results.forEach((result) => {
    if (result?.skipped) {
      summary.skipped += 1
      if (summary.skips.length < 8 && result.reason) {
        summary.skips.push({ name: result?.name || '', reason: result.reason })
      }
    } else if (result?.ok) {
      summary.sent += 1
      if (summary.deliveries.length < 20) {
        summary.deliveries.push({
          name: result?.name || '',
          messageId: result?.messageId || result?.graph?.messageId || '',
          metaStatus: result?.graph?.messageStatus || 'accepted',
        })
      }
    } else {
      summary.failed += 1
      if (summary.failures.length < 8) {
        summary.failures.push({
          name: result?.name || '',
          error: result?.error || 'Not sent',
          metaCode: result?.graph?.errorCode || null,
        })
      }
    }
  })
  return summary
}

const loadFeeContext = async (instutionCode, className) => {
  const filter = { InstutionCode: instutionCode, Status: true }
  if (className) filter.Class = className
  const students = await Student.find(filter)
    .select('First_Name Last_Name Class Section Registration_Number Contact_Number OutstandingAmount AdvanceFeeCredit UsesTransport TransportMonthlyFee')
    .lean()
  await stampStudentsWithRouteFees(instutionCode, students)
  const structures = await FeeStructure.find({ InstutionId: instutionCode }).lean()
  const regs = students.map((student) => String(student.Registration_Number || '').trim()).filter(Boolean)
  const payments = regs.length
    ? await FeePayment.find({ InstutionId: instutionCode, StudentId: { $in: regs } }).lean()
    : []
  const byReg = new Map()
  payments.forEach((payment) => {
    const id = String(payment.StudentId || '').trim()
    if (!byReg.has(id)) byReg.set(id, [])
    byReg.get(id).push(payment)
  })
  return { students, structures, byReg }
}

const sendFeeDemand = async (instutionCode, { className = '', dueDate = '', month = '', registrationNumbers = [] } = {}) => {
  const school = await schoolNameOf(instutionCode)
  const feeMonth = String(month || currentMonthKey()).trim()
  const dueLabel = formatNoticeDate(dueDate)
  if (dueLabel === 'Not set') {
    const error = new Error('Choose the date by which the fee should be paid')
    error.status = 400
    throw error
  }
  const loaded = await loadFeeContext(instutionCode, className)
  const allow = new Set((registrationNumbers || []).map((id) => String(id || '').trim()).filter(Boolean))
  const students = allow.size
    ? loaded.students.filter((student) => allow.has(String(student.Registration_Number || '').trim()))
    : loaded.students
  const { structures, byReg } = loaded
  const results = []
  for (const student of students) {
    const reg = String(student.Registration_Number || '').trim()
    const name = personName(student)
    if (!reg) {
      results.push({ skipped: true, name })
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
    if (payable.outstanding <= 0) {
      results.push({ skipped: true, name })
      continue
    }
    const result = await sendTemplate({
      instutionCode,
      kind: 'fee_demand',
      to: student.Contact_Number,
      recipientName: name,
      template: WHATSAPP_TEMPLATES.fee_demand.name,
      bodyParams: [
        school,
        name,
        student.Class || 'the class',
        reg,
        rupee(payable.currentMonthDue),
        rupee(payable.arrears),
        rupee(payable.outstanding),
        dueLabel,
      ],
      meta: { personId: reg, month: feeMonth, dueDate: dueLabel },
    })
    results.push({ ...result, name })
  }
  return tally(results)
}

const notifyFeePayment = async ({
  instutionCode,
  registrationNumber,
  studentName,
  amount,
  pending,
  paymentMode,
  paidOn,
}) => {
  try {
    const reg = String(registrationNumber || '').trim()
    const student = reg
      ? await Student.findOne({ InstutionCode: instutionCode, Registration_Number: reg })
        .select('First_Name Last_Name Contact_Number')
        .lean()
      : null
    const name = student ? personName(student) : (studentName || 'Student')
    const school = await schoolNameOf(instutionCode)
    return await sendTemplate({
      instutionCode,
      kind: 'fee_payment',
      to: student?.Contact_Number,
      recipientName: name,
      template: WHATSAPP_TEMPLATES.fee_payment.name,
      bodyParams: [
        school,
        rupee(amount),
        formatNoticeDate(paidOn || new Date()),
        String(paymentMode || 'Cash').trim() || 'Cash',
        name,
        reg || 'Not set',
        rupee(pending),
      ],
      meta: { personId: reg },
    })
  } catch (error) {
    logger.error('Fee payment WhatsApp failed', { message: error.message })
    return { ok: false, error: error.message || 'Could not send the receipt' }
  }
}

const notifySalaryPayment = async ({ instutionCode, memberId, teacherName, amount, month }) => {
  try {
    const teacher = await Teacher.findOne({ InstutionCode: instutionCode, Staff_Code: memberId })
      .select('First_Name Last_Name Contact_Number')
      .lean()
    const name = teacher ? personName(teacher) : (teacherName || 'Teacher')
    const school = await schoolNameOf(instutionCode)
    return await sendTemplate({
      instutionCode,
      kind: 'salary_payment',
      to: teacher?.Contact_Number,
      recipientName: name,
      template: WHATSAPP_TEMPLATES.salary_payment.name,
      bodyParams: [name, school, rupee(amount), formatMonthLabel(month)],
      meta: { personId: memberId, month },
    })
  } catch (error) {
    logger.error('Salary WhatsApp failed', { message: error.message })
    return { ok: false, error: error.message || 'Could not send the salary message' }
  }
}

const examDateLabel = (papers) => {
  const days = (papers || [])
    .map((paper) => {
      const raw = paper?.ExamDate || paper?.examDate
      const date = raw ? new Date(raw) : null
      return date && !Number.isNaN(date.getTime()) ? date : null
    })
    .filter(Boolean)
    .sort((a, b) => a - b)
  if (!days.length) return ''
  return formatNoticeDate(days[0])
}

const notifyExamSchedule = async ({ instutionCode, className, examName, papers, registrationNumbers = [] }) => {
  try {
    const when = examDateLabel(papers)
    if (!when) return { sent: 0, skipped: 0, failed: 1, failures: [{ name: '', error: 'Choose the exam start date' }] }
    const allow = (registrationNumbers || []).map((id) => String(id || '').trim()).filter(Boolean)
    const classWanted = String(className || '').trim()
    const classPattern = classWanted
      ? new RegExp(`^\\s*${classWanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i')
      : null
    const filter = { InstutionCode: instutionCode, Status: true }
    if (allow.length) filter.Registration_Number = { $in: allow }
    else if (classPattern) filter.$or = [{ Class: classPattern }, { Class_Code: classPattern }]
    const students = await Student.find(filter)
      .select('First_Name Last_Name Registration_Number Class Contact_Number')
      .lean()
    const school = await schoolNameOf(instutionCode)
    const title = String(examName || 'Exam').trim() || 'Exam'
    const results = []
    if (!students.length) {
      return tally([{
        name: classWanted || 'Exam',
        error: classWanted ? `No students found in ${classWanted}` : 'No student found',
      }])
    }
    for (const student of students) {
      const name = personName(student)
      const result = await sendTemplate({
        instutionCode,
        kind: 'exam_announcement',
        to: student.Contact_Number,
        recipientName: name,
        template: WHATSAPP_TEMPLATES.exam_announcement.name,
        bodyParams: [school, title, name, student.Class || classWanted || 'the class', when],
        meta: { personId: student.Registration_Number, className, examName: title },
      })
      results.push({ ...result, name })
    }
    return tally(results)
  } catch (error) {
    logger.error('Exam WhatsApp failed', { message: error.message })
    return { sent: 0, skipped: 0, failed: 1, failures: [{ name: '', error: error.message }] }
  }
}

const notifyExamResults = async ({ instutionCode, sheets = [] }) => {
  try {
    if (!sheets.length) return tally([{ name: 'Result', error: 'Publish the result before sending it' }])
    const school = await schoolNameOf(instutionCode)
    const ids = [...new Set(sheets.map((sheet) => String(sheet.Student_Id || '').trim()).filter(Boolean))]
    const students = await Student.find({
      InstutionCode: instutionCode,
      Registration_Number: { $in: ids },
    }).select('First_Name Last_Name Registration_Number Contact_Number').lean()
    const byReg = new Map(students.map((student) => [String(student.Registration_Number || '').trim(), student]))
    const results = []
    for (const sheet of sheets) {
      const reg = String(sheet.Student_Id || '').trim()
      const student = byReg.get(reg)
      const name = student ? personName(student) : (sheet.Student_Name || 'Student')
      const examName = String(sheet.Exam_type || 'exam').trim() || 'exam'
      if (!student?.Contact_Number) {
        results.push({ name, error: 'No phone number on the student record' })
        continue
      }
      const result = await sendTemplate({
        instutionCode,
        kind: 'exam_result',
        to: student.Contact_Number,
        recipientName: name,
        template: WHATSAPP_TEMPLATES.exam_result.name,
        bodyParams: [school, name, sheet.Class || student.Class || 'the class', examName],
        meta: { personId: reg, examName },
      })
      results.push({ ...result, name })
    }
    return tally(results)
  } catch (error) {
    logger.error('Exam result WhatsApp failed', { message: error.message })
    return tally([{ name: 'Result', error: error.message || 'Could not send the result' }])
  }
}

const notifyLeaveDecision = async (leave) => {
  try {
    if (!leave || leave.PersonType !== 'Teacher') return
    if (leave.Status !== 'Approved' && leave.Status !== 'Rejected') return
    const teacher = await Teacher.findOne({
      InstutionCode: leave.InstutionCode,
      Staff_Code: leave.MemberId,
    }).select('Contact_Number First_Name Last_Name').lean()
    const name = teacher ? personName(teacher) : (leave.Name || 'Teacher')
    const school = await schoolNameOf(leave.InstutionCode)
    const decidedBy = String(leave.DecidedByName || '').trim() || 'the school office'
    return await sendTemplate({
      instutionCode: leave.InstutionCode,
      kind: 'leave_approval',
      to: teacher?.Contact_Number,
      recipientName: name,
      template: WHATSAPP_TEMPLATES.leave_approval.name,
      bodyParams: [
        name,
        school,
        formatNoticeDate(leave.FromDate),
        formatNoticeDate(leave.ToDate),
        leave.Status,
        decidedBy,
      ],
      meta: { personId: leave.MemberId, status: leave.Status },
    })
  } catch (error) {
    logger.error('Leave WhatsApp failed', { message: error.message })
    return { ok: false, error: error.message || 'Could not send the leave message' }
  }
}

const attendanceDay = (stored) => {
  const raw = String(stored || '').trim()
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  const parts = raw.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/)
  if (parts) {
    const first = Number(parts[1])
    const second = Number(parts[2])
    const year = parts[3]
    const day = second >= 1 && second <= 12 ? first : second
    const month = second >= 1 && second <= 12 ? second : first
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    }
  }
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return ''
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`
}

const sameText = (left, right) => String(left || '').trim().toLowerCase() === String(right || '').trim().toLowerCase()

const sendStudentAttendance = async (instutionCode, month, { className = '', registrationNumbers = [] } = {}) => {
  const key = String(month || currentMonthKey()).trim()
  const classWanted = String(className || '').trim()
  const allow = new Set((registrationNumbers || []).map((id) => String(id || '').trim().toLowerCase()).filter(Boolean))
  const records = await AttendenceRecord.find({ InstutionId: instutionCode })
    .select('Date ClassName Class_Code Attendence')
    .lean()
  const inMonth = records.filter((record) => attendanceDay(record.Date).startsWith(key))
  const classPattern = classWanted
    ? new RegExp(`^\\s*${classWanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i')
    : null
  const classStudents = classPattern
    ? await Student.find({
      InstutionCode: instutionCode,
      $or: [{ Class: classPattern }, { Class_Code: classPattern }],
    }).select('First_Name Last_Name Registration_Number Class Contact_Number').lean()
    : []
  const classRegs = new Set(classStudents.map((student) => String(student.Registration_Number || '').trim().toLowerCase()).filter(Boolean))
  const byStudent = new Map()
  inMonth.forEach((record) => {
    const day = attendanceDay(record.Date)
    const recordMatches = !classWanted
      || sameText(record.ClassName, classWanted)
      || sameText(record.Class_Code, classWanted)
    ;(record.Attendence || []).forEach((mark) => {
      const id = String(mark.StudentId || '').trim()
      if (!id) return
      const idKey = id.toLowerCase()
      if (allow.size && !allow.has(idKey)) return
      if (classWanted && !recordMatches && !classRegs.has(idKey)) return
      if (!byStudent.has(idKey)) byStudent.set(idKey, { id, days: new Map() })
      const present = String(mark.attendance || '').toLowerCase() === 'present' || String(mark.attendance || '').toLowerCase() === 'p'
      const days = byStudent.get(idKey).days
      days.set(day, days.get(day) === true || present)
    })
  })
  const knownIds = [...byStudent.values()].map((entry) => entry.id)
  const students = knownIds.length
    ? await Student.find({
      InstutionCode: instutionCode,
      Registration_Number: { $in: knownIds },
    }).select('First_Name Last_Name Registration_Number Class Contact_Number').lean()
    : []
  const school = await schoolNameOf(instutionCode)
  const label = formatMonthLabel(key)
  const results = []
  if (!students.length) {
    results.push({
      name: classWanted || 'Attendance',
      error: classWanted
        ? `No attendance was found for ${classWanted} in ${label}`
        : `No attendance was found in ${label}`,
    })
    return tally(results)
  }
  if (allow.size) {
    const found = new Set(students.map((student) => String(student.Registration_Number || '').trim().toLowerCase()))
    allow.forEach((id) => {
      if (!found.has(id)) results.push({ name: id, error: 'No attendance this month for this student' })
    })
  }
  for (const student of students) {
    const reg = String(student.Registration_Number || '').trim()
    const name = personName(student)
    const days = byStudent.get(reg.toLowerCase())?.days
    if (!days) {
      results.push({ skipped: true, name, reason: 'No attendance this month' })
      continue
    }
    let present = 0
    let absent = 0
    days.forEach((wasPresent) => {
      if (wasPresent) present += 1
      else absent += 1
    })
    const total = present + absent
    if (!total) {
      results.push({ skipped: true, name })
      continue
    }
    const result = await sendTemplate({
      instutionCode,
      kind: 'student_attendance',
      to: student.Contact_Number,
      recipientName: name,
      template: WHATSAPP_TEMPLATES.student_attendance.name,
      bodyParams: [school, name, label, String(total), String(present), String(absent), attendancePercent(present, total)],
      meta: { personId: reg, month: key },
    })
    results.push({ ...result, name })
  }
  return tally(results)
}

const sendTeacherAttendance = async (instutionCode, month) => {
  const key = String(month || currentMonthKey()).trim()
  const rows = await TeacherAttendance.find({
    InstutionCode: instutionCode,
    AttendanceDate: new RegExp(`^${key}`),
  }).select('TeacherMemberId FinalAttendanceStatus').lean()
  const byTeacher = new Map()
  rows.forEach((row) => {
    const id = String(row.TeacherMemberId || '').trim()
    if (!id) return
    if (!byTeacher.has(id)) byTeacher.set(id, { present: 0, absent: 0, leave: 0 })
    const bucket = byTeacher.get(id)
    if (row.FinalAttendanceStatus === 'Present') bucket.present += 1
    else if (row.FinalAttendanceStatus === 'Absent') bucket.absent += 1
    else if (row.FinalAttendanceStatus === 'Leave') bucket.leave += 1
  })
  const teachers = await Teacher.find({
    InstutionCode: instutionCode,
    Status: true,
    Staff_Code: { $in: [...byTeacher.keys()] },
  }).select('First_Name Last_Name Staff_Code Contact_Number').lean()
  const school = await schoolNameOf(instutionCode)
  const label = formatMonthLabel(key)
  const results = []
  for (const teacher of teachers) {
    const id = String(teacher.Staff_Code || '').trim()
    const name = personName(teacher)
    const counts = byTeacher.get(id) || { present: 0, absent: 0, leave: 0 }
    const total = counts.present + counts.absent + counts.leave
    if (!total) {
      results.push({ skipped: true, name })
      continue
    }
    const result = await sendTemplate({
      instutionCode,
      kind: 'teacher_attendance',
      to: teacher.Contact_Number,
      recipientName: name,
      template: WHATSAPP_TEMPLATES.teacher_attendance.name,
      bodyParams: [
        name,
        school,
        label,
        String(total),
        String(counts.present),
        String(counts.absent),
        String(counts.leave),
      ],
      meta: { personId: id, month: key },
    })
    results.push({ ...result, name })
  }
  return tally(results)
}

const sendSchoolNotice = async (instutionCode, { audience = 'both', subject = '', message = '' } = {}) => {
  const heading = String(subject || '').trim()
  const text = String(message || '').trim()
  if (!heading) {
    const error = new Error('Enter the subject before sending')
    error.status = 400
    throw error
  }
  if (text.length < 3) {
    const error = new Error('Write the announcement message before sending')
    error.status = 400
    throw error
  }
  const school = await schoolNameOf(instutionCode)
  const wantStudents = audience === 'student' || audience === 'both'
  const wantTeachers = audience === 'teacher' || audience === 'both'
  const results = []
  if (wantStudents) {
    const students = await Student.find({ InstutionCode: instutionCode, Status: true })
      .select('First_Name Last_Name Registration_Number Contact_Number')
      .lean()
    for (const student of students) {
      const name = personName(student)
      const result = await sendTemplate({
        instutionCode,
        kind: 'school_notice',
        to: student.Contact_Number,
        recipientName: name,
        template: WHATSAPP_TEMPLATES.school_notice.name,
        headerParams: [heading],
        bodyParams: [school, text],
        meta: { personId: student.Registration_Number, audience: 'student' },
      })
      results.push({ ...result, name })
    }
  }
  if (wantTeachers) {
    const teachers = await Teacher.find({ InstutionCode: instutionCode, Status: true })
      .select('First_Name Last_Name Staff_Code Contact_Number')
      .lean()
    for (const teacher of teachers) {
      const name = personName(teacher)
      const result = await sendTemplate({
        instutionCode,
        kind: 'school_notice',
        to: teacher.Contact_Number,
        recipientName: name,
        template: WHATSAPP_TEMPLATES.school_notice.name,
        headerParams: [heading],
        bodyParams: [school, text],
        meta: { personId: teacher.Staff_Code, audience: 'teacher' },
      })
      results.push({ ...result, name })
    }
  }
  return tally(results)
}

const sendLeaveMessages = async (instutionCode, { status = '', leaveIds = [] } = {}) => {
  const ids = (leaveIds || []).map((id) => String(id || '').trim()).filter(Boolean)
  const filter = {
    InstutionCode: instutionCode,
    PersonType: 'Teacher',
    Status: { $in: ['Approved', 'Rejected'] },
  }
  if (ids.length) filter._id = { $in: ids }
  else if (status === 'Approved' || status === 'Rejected') filter.Status = status
  const leaves = await SchoolLeave.find(filter).lean()
  if (!leaves.length) {
    return tally([{ name: 'Leave', error: 'No decided teacher leave to send' }])
  }
  const results = []
  for (const leave of leaves) {
    const result = await notifyLeaveDecision(leave) || { ok: false, error: 'Could not send the leave message' }
    results.push({ ...result, name: leave.Name || leave.MemberId })
  }
  return tally(results)
}

/**
 * WhatsApp attendance summaries for precomputed daily counts (mobile / date-range).
 * rows: [{ studentId, studentName, present, absent, totalClasses, percent }]
 */
const sendAttendanceCountMessages = async (
  instutionCode,
  { periodLabel = '', rows = [] } = {}
) => {
  const school = await schoolNameOf(instutionCode)
  const label = String(periodLabel || '').trim() || 'this period'
  const regs = rows.map((row) => String(row.studentId || '').trim()).filter(Boolean)
  const students = regs.length
    ? await Student.find({
      InstutionCode: instutionCode,
      Registration_Number: { $in: regs },
    }).select('First_Name Last_Name Registration_Number Contact_Number').lean()
    : []
  const byReg = new Map(
    students.map((student) => [String(student.Registration_Number || '').trim().toLowerCase(), student])
  )
  const results = []

  for (const row of rows) {
    const reg = String(row.studentId || '').trim()
    const name = String(row.studentName || '').trim() || personName(byReg.get(reg.toLowerCase()) || {})
    const total = Number(row.totalClasses || 0)
    const present = Number(row.present || 0)
    const absent = Number(row.absent || 0)
    if (!reg) {
      results.push({ skipped: true, name, reason: 'Missing registration number' })
      continue
    }
    if (!(total > 0)) {
      results.push({ skipped: true, name, reason: 'No attendance in this period' })
      continue
    }
    const student = byReg.get(reg.toLowerCase())
    if (!student) {
      results.push({ skipped: true, name, reason: 'Student not found' })
      continue
    }
    const percent = row.percent != null
      ? String(row.percent)
      : attendancePercent(present, total)
    const result = await sendTemplate({
      instutionCode,
      kind: 'student_attendance',
      to: student.Contact_Number,
      recipientName: name,
      template: WHATSAPP_TEMPLATES.student_attendance.name,
      bodyParams: [school, name, label, String(total), String(present), String(absent), String(percent)],
      meta: { personId: reg, period: label },
    })
    results.push({ ...result, name })
  }

  if (!results.length) {
    results.push({ name: 'Attendance', error: 'No students to notify' })
  }
  return tally(results)
}

module.exports = {
  sendFeeDemand,
  notifyFeePayment,
  notifySalaryPayment,
  notifyExamSchedule,
  notifyExamResults,
  notifyLeaveDecision,
  sendLeaveMessages,
  sendStudentAttendance,
  sendAttendanceCountMessages,
  sendTeacherAttendance,
  sendSchoolNotice,
  loadFeeContext,
  formatNoticeDate,
  personName,
  tally,
}
