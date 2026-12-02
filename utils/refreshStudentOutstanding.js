const Student = require('../models/studentModel')
const FeePayment = require('../models/feePaymentModel')
const FeeStructure = require('../models/feeStructureModel')
const { AcademicYear } = require('../models/academicYearModel')
const { cache } = require('./cache')
const {
  structureForStudent,
  stampStudentsWithRouteFees,
  findFeeStructure,
  studentOutstandingFigures,
  currentMonthKey,
} = require('./feeHeads')

const clearStudentFeeCache = (instCode, student) => {
  const school = String(instCode || student?.InstutionCode || '').trim()
  if (school) cache.deleteByPrefix(`student-list:v3:${school}`)
  if (student?._id) cache.delete(`student:${student._id}`)
  const reg = String(student?.Registration_Number || '').trim()
  if (reg) {
    cache.delete(`student-reg:${reg}`)
    cache.delete(`student-profile:${reg}`)
  }
}

/** Rewrite the student Total due from previous pending plus the current monthly fee. */
const refreshStudentOutstanding = async (instCode, student, options = {}) => {
  if (!student?._id) return null
  const school = String(instCode || student.InstutionCode || '').trim()
  const rawStructure = await findFeeStructure(FeeStructure, school, student.Class, student.Section || '')
  if (options.stampRoute !== false) await stampStudentsWithRouteFees(school, student)
  const structure = structureForStudent(rawStructure, student)
  const year = await AcademicYear.findOne({
    InstutionCode: school,
    Is_Current: true,
    Status: true,
  })
    .select('Year_Name')
    .lean()
  const reg = String(student.Registration_Number || '').trim()
  const payments = reg
    ? await FeePayment.find({ InstutionId: school, StudentId: reg }).lean()
    : []
  const figures = studentOutstandingFigures(student, structure, payments, {
    month: options.month || currentMonthKey(),
    academicYear: year?.Year_Name || '',
    advanceCredit: student.AdvanceFeeCredit,
    settlePayment: options.settlePayment,
  })
  await Student.updateOne(
    { _id: student._id },
    {
      $set: {
        OutstandingAmount: String(figures.outstanding),
        OpeningBalance: String(figures.opening),
        OutstandingAmountManual: false,
      },
    }
  )
  student.OutstandingAmount = String(figures.outstanding)
  student.OpeningBalance = String(figures.opening)
  student.OutstandingAmountManual = false
  clearStudentFeeCache(school, student)
  return figures
}

const refreshClassOutstanding = async (instCode, className, section = '') => {
  const school = String(instCode || '').trim()
  const classLabel = String(className || '').trim()
  if (!school || !classLabel) return
  const filter = { InstutionCode: school, Status: true, Class: classLabel }
  const sectionLabel = String(section || '').trim()
  if (sectionLabel) filter.Section = sectionLabel
  const students = await Student.find(filter)
  for (const student of students) {
    await refreshStudentOutstanding(school, student)
  }
}

module.exports = {
  refreshStudentOutstanding,
  refreshClassOutstanding,
  clearStudentFeeCache,
}
