const Student = require('../models/studentModel')
const FeeStructure = require('../models/feeStructureModel')
const FeePayment = require('../models/feePaymentModel')
const { AcademicYear } = require('../models/academicYearModel')
const { cache } = require('../utils/cache')
const { serializeOtherFeeBreakdown } = require('./otherFeeSubtypes')
const {
  findFeeStructure,
  structureForStudent,
  stampStudentsWithRouteFees,
  getMarkedMonthlyHeads,
  isSystemMonthlyGeneration,
  computeDueContext,
  currentMonthKey,
  roundMoney,
  scaleMonthlyHeads,
} = require('./feeHeads')

const standardAmount = (heads, key) => {
  const head = heads.find((item) => item.key === key && !item.isOtherSubtype)
  return head ? head.amount : 0
}

/**
 * Rewrite this month's unpaid generated bill so it matches the student's concession.
 * A month that is already paid stays as it was. The next generation uses the new setup.
 */
const syncStudentConcessionBill = async (instCode, registrationNumber) => {
  const school = String(instCode || '').trim()
  const reg = String(registrationNumber || '').trim()
  const student = await Student.findOne({ InstutionCode: school, Registration_Number: reg })
  if (!student) return { billStatus: 'missing-student' }

  await stampStudentsWithRouteFees(school, student)
  const structure = structureForStudent(
    await findFeeStructure(FeeStructure, school, student.Class, student.Section || ''),
    student
  )
  const month = currentMonthKey()
  const yearDoc = await AcademicYear.findOne({
    InstutionCode: school,
    Is_Current: true,
    Status: true,
  }).lean()
  const academicYear = yearDoc?.Year_Name || ''
  const payments = await FeePayment.find({ InstutionId: school, StudentId: reg }).lean()
  const system = payments.find((row) => isSystemMonthlyGeneration(row, month))
  const monthDue = structure
    ? computeDueContext({
        structure,
        payments,
        month,
        academicYear,
        advanceCredit: student.AdvanceFeeCredit,
      }).monthlyDue
    : 0
  const paid = Boolean(system) && monthDue <= 0.009

  let billStatus = 'not-generated'
  if (system && paid) billStatus = 'paid'
  else if (system && structure) {
    billStatus = 'unpaid'
    const appliedCredit = roundMoney(Number(system.AdvanceCreditApplied || 0) || 0)
    const fullMonthlyHeads = getMarkedMonthlyHeads(structure)
    const fullMonthly = fullMonthlyHeads.reduce((sum, head) => sum + Number(head.amount || 0), 0)
    const monthlyHeads = scaleMonthlyHeads(
      fullMonthlyHeads,
      roundMoney(Math.max(0, fullMonthly - appliedCredit))
    ).filter((head) => head.frequency === 'monthly')
    const otherBreakdown = monthlyHeads
      .filter((head) => head.isOtherSubtype)
      .map((head) => ({
        key: head.key,
        name: head.label,
        amount: head.amount,
        frequency: 'monthly',
      }))
    const meta = structure.ConcessionMeta || { concessionAmount: 0 }
    await FeePayment.updateOne(
      { _id: system._id },
      {
        $set: {
          TutionFee: String(standardAmount(monthlyHeads, 'TutionFee')),
          LibraryFee: String(standardAmount(monthlyHeads, 'LibraryFee')),
          ActivityFee: String(standardAmount(monthlyHeads, 'ActivityFee')),
          ExamFee: String(standardAmount(monthlyHeads, 'ExamFee')),
          UniformFee: String(standardAmount(monthlyHeads, 'UniformFee')),
          ProspectusFee: String(standardAmount(monthlyHeads, 'ProspectusFee')),
          AdmissionFee: String(standardAmount(monthlyHeads, 'AdmissionFee')),
          TransportFee: String(standardAmount(monthlyHeads, 'TransportFee')),
          OtherFee: String(otherBreakdown.reduce((sum, item) => sum + item.amount, 0)),
          OtherFeeBreakdown: serializeOtherFeeBreakdown(otherBreakdown),
          SelectedFeeHeads: monthlyHeads.map((head) => head.key),
          ConcessionAmount: String(meta.concessionAmount || 0),
        },
      }
    )
    system.TutionFee = String(standardAmount(monthlyHeads, 'TutionFee'))
    system.LibraryFee = String(standardAmount(monthlyHeads, 'LibraryFee'))
    system.ActivityFee = String(standardAmount(monthlyHeads, 'ActivityFee'))
    system.ExamFee = String(standardAmount(monthlyHeads, 'ExamFee'))
    system.UniformFee = String(standardAmount(monthlyHeads, 'UniformFee'))
    system.ProspectusFee = String(standardAmount(monthlyHeads, 'ProspectusFee'))
    system.AdmissionFee = String(standardAmount(monthlyHeads, 'AdmissionFee'))
    system.TransportFee = String(standardAmount(monthlyHeads, 'TransportFee'))
    system.OtherFee = String(otherBreakdown.reduce((sum, item) => sum + item.amount, 0))
    system.OtherFeeBreakdown = serializeOtherFeeBreakdown(otherBreakdown)
  }

  if (structure) {
    const { refreshStudentOutstanding } = require('./refreshStudentOutstanding')
    await refreshStudentOutstanding(school, student)
  }

  cache.delete(`student:${student._id}`)
  cache.delete(`student-reg:${reg}`)
  cache.delete(`student-profile:${reg}`)

  return {
    billStatus,
    preview: structure?.ConcessionMeta || null,
  }
}

module.exports = { syncStudentConcessionBill }
