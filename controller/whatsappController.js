const WhatsAppLog = require('../models/whatsappLogModel')
const FeePayment = require('../models/feePaymentModel')
const SchoolLeave = require('../models/schoolLeaveModel')
const { TeacherSalaryPayment } = require('../models/teacherSalaryModel')
const studentMarksheetModel = require('../models/studentMarksheetModel')
const { assertWhatsAppClick, takeWhatsAppClick } = require('../utils/schoolFeatures')
const { configured } = require('../utils/whatsapp')
const { templateList } = require('../utils/whatsappTemplates')
const {
  sendFeeDemand,
  sendStudentAttendance,
  sendTeacherAttendance,
  sendSchoolNotice,
  notifyFeePayment,
  notifyExamSchedule,
  notifyExamResults,
  notifySalaryPayment,
  notifyLeaveDecision,
  sendLeaveMessages,
} = require('../utils/whatsappNotices')

const roleOf = (user) => String(user?.UserType || '').trim().toLowerCase().replace(/\s+/g, '')
const CAN_SEND = new Set(['admin', 'superadmin', 'accountant', 'accountscoordinator', 'accountcoordinator'])

const deny = (req, res) => {
  if (!CAN_SEND.has(roleOf(req.user))) {
    res.status(403).json({ success: false, message: 'You cannot send WhatsApp messages' })
    return true
  }
  if (!req.user?.InstutionCode) {
    res.status(401).json({ success: false, message: 'User authentication required' })
    return true
  }
  return false
}

const monthOk = (value) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value || '').trim())

const rejectClick = (res, key, gate) => {
  res.status(403).json({
    success: false,
    code: gate.code,
    feature: key,
    message: gate.message,
  })
}

const planDenied = async (req, res, key) => {
  const gate = await assertWhatsAppClick(req.user, key)
  if (gate.ok) return false
  rejectClick(res, key, gate)
  return true
}

const chargeDenied = async (req, res, key) => {
  const gate = await takeWhatsAppClick(req.user, key)
  if (gate.ok) return false
  rejectClick(res, key, gate)
  return true
}

const setup = async (req, res) => {
  if (deny(req, res)) return
  return res.json({
    success: true,
    data: {
      configured: configured(),
      language: String(process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en').trim() || 'en',
      templates: templateList(),
    },
  })
}

const notice = async (req, res) => {
  try {
    if (deny(req, res)) return
    if (await planDenied(req, res, 'whatsappNotice')) return
    const audience = String(req.body.audience || 'both').trim().toLowerCase()
    if (!['student', 'teacher', 'both'].includes(audience)) {
      return res.status(400).json({ success: false, message: 'Choose students, teachers, or both' })
    }
    if (await chargeDenied(req, res, 'whatsappNotice')) return
    const summary = await sendSchoolNotice(req.user.InstutionCode, {
      audience,
      subject: req.body.subject,
      message: req.body.message,
    })
    req.auditFeature = 'WhatsApp'
    req.auditMeta = { summary: `School notice sent to ${audience}. Sent ${summary.sent}, failed ${summary.failed}.` }
    return res.json({ success: true, message: 'School notice processed', data: summary })
  } catch (error) {
    const status = error.status || 500
    return res.status(status).json({ success: false, message: error.message || 'Could not send the notice' })
  }
}

const feeDemand = async (req, res) => {
  try {
    if (deny(req, res)) return
    if (await planDenied(req, res, 'whatsappFeeDemand')) return
    const dueDate = String(req.body.dueDate || '').trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
      return res.status(400).json({ success: false, message: 'Choose the date by which the fee should be paid' })
    }
    if (await chargeDenied(req, res, 'whatsappFeeDemand')) return
    const summary = await sendFeeDemand(req.user.InstutionCode, {
      className: String(req.body.className || '').trim(),
      dueDate,
      month: String(req.body.month || '').trim(),
      registrationNumbers: Array.isArray(req.body.registrationNumbers) ? req.body.registrationNumbers : [],
    })
    req.auditFeature = 'WhatsApp'
    req.auditMeta = { summary: `Fee demands sent. Sent ${summary.sent}, skipped ${summary.skipped}, failed ${summary.failed}.` }
    return res.json({ success: true, message: 'Fee demands processed', data: summary })
  } catch (error) {
    return res.status(error.status || 500).json({ success: false, message: error.message || 'Could not send fee demands' })
  }
}

const feeReceipt = async (req, res) => {
  try {
    if (deny(req, res)) return
    if (await planDenied(req, res, 'whatsappFeeReceipt')) return
    const payment = await FeePayment.findOne({
      _id: req.body.paymentId,
      InstutionId: req.user.InstutionCode,
    }).lean()
    if (!payment) return res.status(404).json({ success: false, message: 'Payment not found' })
    if (String(payment.PaymentMode || '') === 'SYSTEM' || !(Number(payment.PaidAmount) > 0)) {
      return res.status(400).json({ success: false, message: 'This record is not a collected payment' })
    }
    if (payment.Status && payment.Status !== 'Success') {
      return res.status(400).json({ success: false, message: 'Approve the payment before sending the receipt' })
    }
    if (await chargeDenied(req, res, 'whatsappFeeReceipt')) return
    const result = await notifyFeePayment({
      instutionCode: req.user.InstutionCode,
      registrationNumber: payment.StudentId,
      studentName: payment.StudentName,
      amount: payment.PaidAmount,
      pending: payment.PendingAmount,
      paymentMode: payment.PaymentMode,
      paidOn: payment.createdAt || payment.Date,
    })
    req.auditFeature = 'WhatsApp'
    req.auditMeta = { summary: `Fee receipt sent on WhatsApp for ${payment.StudentName || payment.StudentId}.` }
    if (!result?.ok) {
      return res.status(400).json({ success: false, message: result?.error || 'Could not send the receipt' })
    }
    return res.json({ success: true, message: 'Payment receipt sent on WhatsApp' })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not send the receipt' })
  }
}

const examNotice = async (req, res) => {
  try {
    if (deny(req, res)) return
    if (await planDenied(req, res, 'whatsappExamNotice')) return
    const className = String(req.body.className || '').trim()
    const examName = String(req.body.examName || '').trim()
    const examDate = String(req.body.examDate || '').trim()
    if (!className || !examName || !/^\d{4}-\d{2}-\d{2}$/.test(examDate)) {
      return res.status(400).json({ success: false, message: 'Choose the class, exam name, and start date' })
    }
    if (await chargeDenied(req, res, 'whatsappExamNotice')) return
    const summary = await notifyExamSchedule({
      instutionCode: req.user.InstutionCode,
      className,
      examName,
      papers: [{ ExamDate: examDate }],
      registrationNumbers: Array.isArray(req.body.registrationNumbers) ? req.body.registrationNumbers : [],
    })
    req.auditFeature = 'WhatsApp'
    req.auditMeta = { summary: `Exam date WhatsApp for ${examName}, ${className}. Sent ${summary?.sent || 0}.` }
    return res.json({ success: true, message: 'Exam date processed', data: summary || { sent: 0, skipped: 0, failed: 0 } })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not send the exam date' })
  }
}

const examResult = async (req, res) => {
  try {
    if (deny(req, res)) return
    if (await planDenied(req, res, 'whatsappExamResult')) return
    const sheet = await studentMarksheetModel.findOne({
      _id: req.body.marksheetId,
      Instution_Id: req.user.InstutionCode,
      Publish: true,
    }).select('Student_Id Student_Name Class Exam_type').lean()
    if (!sheet) return res.status(404).json({ success: false, message: 'Publish the result before sending it' })
    if (await chargeDenied(req, res, 'whatsappExamResult')) return
    const summary = await notifyExamResults({ instutionCode: req.user.InstutionCode, sheets: [sheet] })
    req.auditFeature = 'WhatsApp'
    req.auditMeta = { summary: `Exam result WhatsApp for ${sheet.Student_Name || sheet.Student_Id}. Sent ${summary.sent}.` }
    if (!summary.sent) {
      return res.status(400).json({ success: false, message: summary.failures?.[0]?.error || 'Could not send the result', data: summary })
    }
    return res.json({ success: true, message: 'Result sent on WhatsApp', data: summary })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not send the result' })
  }
}

const examResults = async (req, res) => {
  try {
    if (deny(req, res)) return
    if (await planDenied(req, res, 'whatsappExamResult')) return
    const className = String(req.body.className || '').trim()
    const examType = String(req.body.examType || '').trim()
    const year = String(req.body.year || '').trim()
    const allSchool = req.body.allSchool === true || String(req.body.allSchool || '').toLowerCase() === 'true'
    if (!examType || (!className && !allSchool)) {
      return res.status(400).json({ success: false, message: 'Choose the class and exam' })
    }
    const query = {
      Instution_Id: req.user.InstutionCode,
      Publish: true,
      Exam_type: examType,
      ...(allSchool ? {} : { Class: className }),
    }
    let sheets = await studentMarksheetModel.find(year ? { ...query, Year: year } : query)
      .select('Student_Id Student_Name Class Exam_type').lean()
    if (!sheets.length && year) {
      sheets = await studentMarksheetModel.find({ ...query, Year: new RegExp(year.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })
        .select('Student_Id Student_Name Class Exam_type').lean()
    }
    if (!sheets.length) {
      return res.status(400).json({ success: false, message: 'Publish the results before sending them' })
    }
    if (await chargeDenied(req, res, 'whatsappExamResult')) return
    const summary = await notifyExamResults({ instutionCode: req.user.InstutionCode, sheets })
    req.auditFeature = 'WhatsApp'
    req.auditMeta = { summary: `Exam result WhatsApp for ${examType}, ${className}. Sent ${summary.sent}, failed ${summary.failed}.` }
    if (!summary.sent) {
      return res.status(400).json({ success: false, message: summary.failures?.[0]?.error || 'Could not send the results', data: summary })
    }
    return res.json({ success: true, message: 'Results sent on WhatsApp', data: summary })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not send the results' })
  }
}

const salaryCredit = async (req, res) => {
  try {
    if (deny(req, res)) return
    if (await planDenied(req, res, 'whatsappSalary')) return
    const payment = await TeacherSalaryPayment.findOne({
      _id: req.body.paymentId,
      InstutionCode: req.user.InstutionCode,
    }).lean()
    if (!payment) return res.status(404).json({ success: false, message: 'Salary payment not found' })
    if (await chargeDenied(req, res, 'whatsappSalary')) return
    const result = await notifySalaryPayment({
      instutionCode: req.user.InstutionCode,
      memberId: payment.TeacherMemberId,
      teacherName: payment.TeacherName,
      amount: payment.PaidAmount,
      month: payment.Month,
    })
    req.auditFeature = 'WhatsApp'
    req.auditMeta = { summary: `Salary WhatsApp for ${payment.TeacherName || payment.TeacherMemberId}.` }
    if (!result?.ok) return res.status(400).json({ success: false, message: result?.error || 'Could not send the salary message' })
    return res.json({ success: true, message: 'Salary message sent on WhatsApp' })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not send the salary message' })
  }
}

const leaveMessage = async (req, res) => {
  try {
    if (deny(req, res)) return
    if (await planDenied(req, res, 'whatsappLeave')) return
    const leave = await SchoolLeave.findOne({
      _id: req.body.leaveId,
      InstutionCode: req.user.InstutionCode,
    })
    if (!leave) return res.status(404).json({ success: false, message: 'Leave request not found' })
    if (leave.PersonType !== 'Teacher') {
      return res.status(400).json({ success: false, message: 'WhatsApp leave messages are for teachers' })
    }
    if (leave.Status === 'Pending') {
      return res.status(400).json({ success: false, message: 'Approve or reject the leave first' })
    }
    if (await chargeDenied(req, res, 'whatsappLeave')) return
    const result = await notifyLeaveDecision(leave)
    req.auditFeature = 'WhatsApp'
    req.auditMeta = { summary: `Leave WhatsApp for ${leave.Name || leave.MemberId}: ${leave.Status}.` }
    if (!result?.ok) return res.status(400).json({ success: false, message: result?.error || 'Could not send the leave message' })
    return res.json({ success: true, message: 'Leave update sent on WhatsApp' })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not send the leave message' })
  }
}

const leaveMessages = async (req, res) => {
  try {
    if (deny(req, res)) return
    if (await planDenied(req, res, 'whatsappLeave')) return
    if (await chargeDenied(req, res, 'whatsappLeave')) return
    const summary = await sendLeaveMessages(req.user.InstutionCode, {
      status: String(req.body.status || '').trim(),
      leaveIds: Array.isArray(req.body.leaveIds) ? req.body.leaveIds : [],
    })
    req.auditFeature = 'WhatsApp'
    req.auditMeta = { summary: `Leave WhatsApp. Sent ${summary.sent}, skipped ${summary.skipped}, failed ${summary.failed}.` }
    return res.json({ success: true, message: 'Leave messages processed', data: summary })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not send the leave messages' })
  }
}

const studentAttendance = async (req, res) => {
  try {
    if (deny(req, res)) return
    if (await planDenied(req, res, 'whatsappStudentAttendance')) return
    const month = String(req.body.month || '').trim()
    if (!monthOk(month)) return res.status(400).json({ success: false, message: 'Choose a month' })
    if (await chargeDenied(req, res, 'whatsappStudentAttendance')) return
    const summary = await sendStudentAttendance(req.user.InstutionCode, month, {
      className: String(req.body.className || '').trim(),
      registrationNumbers: Array.isArray(req.body.registrationNumbers) ? req.body.registrationNumbers : [],
    })
    req.auditFeature = 'WhatsApp'
    req.auditMeta = { summary: `Student attendance summaries for ${month}. Sent ${summary.sent}, skipped ${summary.skipped}, failed ${summary.failed}.` }
    return res.json({ success: true, message: 'Student attendance messages processed', data: summary })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not send attendance summaries' })
  }
}

const teacherAttendance = async (req, res) => {
  try {
    if (deny(req, res)) return
    if (await planDenied(req, res, 'whatsappTeacherAttendance')) return
    const month = String(req.body.month || '').trim()
    if (!monthOk(month)) return res.status(400).json({ success: false, message: 'Choose a month' })
    if (await chargeDenied(req, res, 'whatsappTeacherAttendance')) return
    const summary = await sendTeacherAttendance(req.user.InstutionCode, month)
    req.auditFeature = 'WhatsApp'
    req.auditMeta = { summary: `Teacher attendance summaries for ${month}. Sent ${summary.sent}, skipped ${summary.skipped}, failed ${summary.failed}.` }
    return res.json({ success: true, message: 'Teacher attendance messages processed', data: summary })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not send attendance summaries' })
  }
}

const log = async (req, res) => {
  try {
    if (deny(req, res)) return
    const rows = await WhatsAppLog.find({ InstutionCode: req.user.InstutionCode })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean()
    return res.json({ success: true, data: rows })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load WhatsApp log' })
  }
}

module.exports = {
  setup,
  notice,
  feeDemand,
  feeReceipt,
  examNotice,
  examResult,
  examResults,
  salaryCredit,
  leaveMessage,
  leaveMessages,
  studentAttendance,
  teacherAttendance,
  log,
}
