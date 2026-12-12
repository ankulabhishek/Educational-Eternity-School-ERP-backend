const Student = require('../models/studentModel')
const FeeStructure = require('../models/feeStructureModel')
const FeePayment = require('../models/feePaymentModel')
const FeeConcession = require('../models/feeConcessionModel')
const { syncStudentConcessionBill } = require('../utils/syncConcessionBill')
const {
  findFeeStructure,
  structureForStudent,
  stampStudentsWithRouteFees,
  buildHeadsFromStructure,
  isSystemMonthlyGeneration,
  computeDueContext,
  currentMonthKey,
} = require('../utils/feeHeads')
const { normalizeConcession } = require('../utils/feeConcession')

const roleOf = (req) => String(req.user?.UserType || '').trim().toLowerCase().replace(/\s+/g, '')

const CAN_MANAGE = new Set([
  'admin',
  'superadmin',
  'accountant',
  'accountscoordinator',
  'accountcoordinator',
])

const escapeRegex = (value) => String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const deny = (req, res) => {
  if (!CAN_MANAGE.has(roleOf(req))) {
    res.status(403).json({ success: false, message: 'You cannot change fee concessions' })
    return true
  }
  if (!req.user?.InstutionCode) {
    res.status(401).json({ success: false, message: 'User authentication required' })
    return true
  }
  return false
}

const studentName = (student) =>
  `${student?.First_Name || ''} ${student?.Last_Name || ''}`.trim()

const rupee = (value) => `Rs ${Number(value || 0)}`

const describeConcession = (student, reg, normalized, preview) => {
  const name = studentName(student) || reg
  const lines = Array.isArray(preview?.lines) ? preview.lines : []
  const parts = (normalized?.Heads || []).map((rule) => {
    const line = lines.find((item) => item.key === rule.FeeKey)
    const label = line?.label || rule.FeeKey
    return rule.Mode === 'percent' ? `${label} ${rule.Value}%` : `${label} ${rupee(rule.Value)}`
  })
  if (normalized?.TotalMode === 'percent') parts.push(`month total ${normalized.TotalValue}%`)
  if (normalized?.TotalMode === 'amount') parts.push(`month total ${rupee(normalized.TotalValue)}`)
  const detail = parts.length ? parts.join(', ') : 'no concession'
  return `Fee concession for ${name} (${reg}), ${student?.Class || 'class not set'}: ${detail}`
}

const rememberAudit = (req, summary, extra = {}) => {
  req.auditFeature = 'Fee concession'
  req.auditMeta = { summary, ...extra }
}

const publicConcession = (row) => {
  if (!row) return null
  return {
    registrationNumber: row.Registration_Number,
    studentName: row.StudentName || '',
    className: row.Class || '',
    section: row.Section || '',
    heads: (row.Heads || []).map((rule) => ({
      feeKey: rule.FeeKey,
      mode: rule.Mode,
      value: rule.Value,
    })),
    totalMode: row.TotalMode || 'none',
    totalValue: row.TotalValue || 0,
    note: row.Note || '',
  }
}

const billStatusFor = async (school, reg, structure) => {
  const month = currentMonthKey()
  const payments = await FeePayment.find({ InstutionId: school, StudentId: reg }).lean()
  const system = payments.find((row) => isSystemMonthlyGeneration(row, month))
  if (!system) return 'not-generated'
  if (!structure) return 'unpaid'
  const due = computeDueContext({ structure, payments, month }).monthlyDue
  return due <= 0.009 ? 'paid' : 'unpaid'
}

const grossLinesForStudent = async (school, student) => {
  await stampStudentsWithRouteFees(school, student)
  const saved = student.FeeConcession || null
  student.FeeConcession = null
  const structure = structureForStudent(
    await findFeeStructure(FeeStructure, school, student.Class, student.Section || ''),
    student
  )
  student.FeeConcession = saved
  const lines = structure
    ? buildHeadsFromStructure(structure).map((head) => ({
        key: head.key,
        label: head.label,
        frequency: head.frequency,
        gross: head.amount,
      }))
    : []
  return { saved, lines, structure }
}

const index = async (req, res) => {
  try {
    if (deny(req, res)) return
    const school = req.user.InstutionCode
    const rows = await FeeConcession.find({ InstutionCode: school, Active: { $ne: false } })
      .sort({ StudentName: 1 })
      .lean()
    return res.json({ success: true, data: rows.map(publicConcession) })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load concessions' })
  }
}

const mapStudentOption = (student) => ({
  registrationNumber: student.Registration_Number,
  studentName: studentName(student),
  className: student.Class || student.ClassName || student.Class_Name || '',
  section: student.Section || '',
})

const searchStudents = async (req, res) => {
  try {
    if (deny(req, res)) return
    const school = req.user.InstutionCode
    const q = String(req.query.q || '').trim()
    if (q.length < 1) return res.json({ success: true, data: [] })
    const pattern = new RegExp(escapeRegex(q), 'i')
    const students = await Student.find({
      InstutionCode: school,
      Status: true,
      $or: [
        { Registration_Number: pattern },
        { First_Name: pattern },
        { Last_Name: pattern },
      ],
    })
      .select('Registration_Number First_Name Last_Name Class ClassName Class_Name Section')
      .limit(20)
      .lean()
    return res.json({
      success: true,
      data: students.map(mapStudentOption),
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not search students' })
  }
}

/** Class-scoped student list for fee concession picker (searchable combo). */
const studentsByClass = async (req, res) => {
  try {
    if (deny(req, res)) return
    const school = req.user.InstutionCode
    const className = String(req.query.class || req.query.Class || '').trim()
    const section = String(req.query.section || req.query.Section || '').trim()
    const q = String(req.query.q || '').trim()
    if (!className) return res.json({ success: true, data: [] })

    const classPattern = new RegExp(`^${escapeRegex(className)}$`, 'i')
    const and = [
      { InstutionCode: school },
      { Status: true },
      {
        $or: [{ Class: classPattern }, { ClassName: classPattern }, { Class_Name: classPattern }],
      },
    ]
    if (section) {
      and.push({ Section: new RegExp(`^${escapeRegex(section)}$`, 'i') })
    }
    if (q) {
      const pattern = new RegExp(escapeRegex(q), 'i')
      and.push({
        $or: [
          { Registration_Number: pattern },
          { First_Name: pattern },
          { Last_Name: pattern },
        ],
      })
    }

    const students = await Student.find({ $and: and })
      .select('Registration_Number First_Name Last_Name Class ClassName Class_Name Section')
      .sort({ First_Name: 1, Last_Name: 1, Registration_Number: 1 })
      .limit(q ? 50 : 500)
      .lean()

    return res.json({
      success: true,
      data: students.map(mapStudentOption),
    })
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || 'Could not load students for this class',
    })
  }
}

const show = async (req, res) => {
  try {
    if (deny(req, res)) return
    const school = req.user.InstutionCode
    const reg = String(req.params.registrationNumber || '').trim()
    const student = await Student.findOne({
      InstutionCode: school,
      Registration_Number: reg,
      Status: true,
    }).lean()
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student not found' })
    }
    const { saved, lines, structure } = await grossLinesForStudent(school, student)
    const billStatus = await billStatusFor(school, reg, structure)
    return res.json({
      success: true,
      data: {
        student: {
          registrationNumber: student.Registration_Number,
          studentName: studentName(student),
          className: student.Class || '',
          section: student.Section || '',
        },
        lines,
        concession: publicConcession(saved),
        billStatus,
      },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not open this concession' })
  }
}

const save = async (req, res) => {
  try {
    if (deny(req, res)) return
    const school = req.user.InstutionCode
    const reg = String(req.params.registrationNumber || '').trim()
    const student = await Student.findOne({
      InstutionCode: school,
      Registration_Number: reg,
      Status: true,
    })
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student not found' })
    }

    const normalized = normalizeConcession({
      Heads: req.body.heads || req.body.Heads,
      TotalMode: req.body.totalMode || req.body.TotalMode,
      TotalValue: req.body.totalValue ?? req.body.TotalValue,
      Active: true,
    })
    if (!normalized) {
      return res.status(400).json({
        success: false,
        message: 'Add a concession on at least one fee type, or on the month total',
      })
    }

    const { refreshStudentOutstanding } = require('../utils/refreshStudentOutstanding')
    await refreshStudentOutstanding(school, student)
    const saved = await FeeConcession.findOneAndUpdate(
      { InstutionCode: school, Registration_Number: reg },
      {
        $set: {
          InstutionCode: school,
          Registration_Number: reg,
          StudentName: studentName(student),
          Class: student.Class || '',
          Section: student.Section || '',
          Heads: normalized.Heads,
          TotalMode: normalized.TotalMode,
          TotalValue: normalized.TotalValue,
          Note: String(req.body.note || req.body.Note || '').trim(),
          Active: true,
        },
      },
      { upsert: true, new: true }
    ).lean()

    const sync = await syncStudentConcessionBill(school, reg)
    rememberAudit(req, describeConcession(student, reg, normalized, sync.preview), {
      registrationNumber: reg,
      studentName: studentName(student),
      className: student.Class || '',
      billStatus: sync.billStatus,
      heads: normalized.Heads,
      totalMode: normalized.TotalMode,
      totalValue: normalized.TotalValue,
    })
    return res.json({
      success: true,
      message: 'Concession saved',
      data: {
        concession: publicConcession(saved),
        billStatus: sync.billStatus,
        preview: sync.preview,
      },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not save the concession' })
  }
}

const remove = async (req, res) => {
  try {
    if (deny(req, res)) return
    const school = req.user.InstutionCode
    const reg = String(req.params.registrationNumber || '').trim()
    const existing = await FeeConcession.findOne({ InstutionCode: school, Registration_Number: reg }).lean()
    const student = await Student.findOne({ InstutionCode: school, Registration_Number: reg })
    if (student) {
      const { refreshStudentOutstanding } = require('../utils/refreshStudentOutstanding')
      await refreshStudentOutstanding(school, student)
    }
    await FeeConcession.deleteOne({ InstutionCode: school, Registration_Number: reg })
    const sync = await syncStudentConcessionBill(school, reg)
    const name = existing?.StudentName || reg
    rememberAudit(req, `Removed fee concession for ${name} (${reg})`, {
      registrationNumber: reg,
      studentName: name,
      className: existing?.Class || '',
      billStatus: sync.billStatus,
    })
    return res.json({
      success: true,
      message: 'Concession removed',
      data: { billStatus: sync.billStatus },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not remove the concession' })
  }
}

module.exports = { index, searchStudents, studentsByClass, show, save, remove }
