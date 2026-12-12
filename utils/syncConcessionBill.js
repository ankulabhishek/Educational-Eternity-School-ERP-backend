const Student = require('../models/studentModel')
const FeeStructure = require('../models/feeStructureModel')
const FeePayment = require('../models/feePaymentModel')
const FeeConcession = require('../models/feeConcessionModel')
const { AcademicYear } = require('../models/academicYearModel')
const { cache } = require('../utils/cache')
const { serializeOtherFeeBreakdown } = require('./otherFeeSubtypes')
const {
  findFeeStructure,
  structureForStudent,
  stampStudentsWithRouteFees,
  getMarkedMonthlyHeads,
  isSystemMonthlyGeneration,
  currentMonthKey,
  roundMoney,
  scaleMonthlyHeads,
  billedPastMonthAmount,
  sumHeadsByFrequency,
  paymentCountsAsPaid,
  isMonthAdvanceCovered,
  toAmount,
} = require('./feeHeads')

const standardAmount = (heads, key) => {
  const head = heads.find((item) => item.key === key && !item.isOtherSubtype)
  return head ? head.amount : 0
}

const rewriteSystemBillFromStructure = async (system, structure) => {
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
  const patch = {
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
  }
  await FeePayment.updateOne({ _id: system._id }, { $set: patch })
  Object.assign(system, patch)
  return meta
}

/**
 * Rewrite this month's generated SYSTEM bill so it matches the student's concession.
 * Locked only when the month is advance-covered, or cash was collected and the bill
 * already matches the live (concessioned) month total.
 */
const syncStudentConcessionBill = async (instCode, registrationNumber) => {
  const school = String(instCode || '').trim()
  const reg = String(registrationNumber || '').trim()
  const student = await Student.findOne({ InstutionCode: school, Registration_Number: reg })
  if (!student) return { billStatus: 'missing-student' }

  await stampStudentsWithRouteFees(school, student)
  // Force the latest concession row onto the student (do not rely only on stamp timing).
  const concession = await FeeConcession.findOne({
    InstutionCode: school,
    Registration_Number: reg,
    Active: { $ne: false },
  }).lean()
  student.FeeConcession = concession || null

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

  let billStatus = 'not-generated'
  let preview = structure?.ConcessionMeta || null

  if (!system) {
    billStatus = 'not-generated'
  } else if (!structure) {
    billStatus = 'unpaid'
  } else if (isMonthAdvanceCovered(payments, month)) {
    billStatus = 'paid'
  } else {
    const liveNet = sumHeadsByFrequency(structure, 'monthly')
    const liveConcession = toAmount(structure?.ConcessionMeta?.concessionAmount)
    const billed = billedPastMonthAmount(system, 0)
    const billConcession = toAmount(system.ConcessionAmount)
    const alreadySynced =
      Math.abs(billed - liveNet) <= 1 && Math.abs(billConcession - liveConcession) <= 1
    const hasCashTowardMonth = payments.some(
      (payment) =>
        paymentCountsAsPaid(payment) &&
        !payment?.IsAdvancePayment &&
        String(payment.Month || '').trim() === month &&
        toAmount(payment.PaidAmount) > 0
    )

    // Never treat "due is 0 because of 100% concession on a live structure" as paid
    // while the SYSTEM bill still holds the old full amounts.
    const locked = hasCashTowardMonth && alreadySynced
    if (locked) {
      billStatus = 'paid'
    } else {
      billStatus = hasCashTowardMonth ? 'paid' : 'unpaid'
      preview = (await rewriteSystemBillFromStructure(system, structure)) || preview
    }
  }

  if (structure) {
    const { refreshStudentOutstanding } = require('./refreshStudentOutstanding')
    await refreshStudentOutstanding(school, student)
  }

  cache.delete(`student:${student._id}`)
  cache.delete(`student-reg:${reg}`)
  cache.delete(`student-profile:${reg}`)
  if (academicYear) {
    // keep shape stable for callers
  }

  return {
    billStatus,
    preview,
  }
}

module.exports = { syncStudentConcessionBill }
