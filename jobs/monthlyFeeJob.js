const dayjs = require('dayjs');

const Student = require('../models/studentModel');
const FeeStructure = require('../models/feeStructureModel');
const FeePayment = require('../models/feePaymentModel');
const { AcademicYear } = require('../models/academicYearModel');
const { logger } = require('../utils/logger');
const { cache } = require('../utils/cache');
const { refreshStudentOutstanding } = require('../utils/refreshStudentOutstanding');
const {
  getMarkedMonthlyHeads,
  computeDueContext,
  isMonthAdvanceCovered,
  getPreviousMonthlyPending,
  computeStudentTotalPayable,
  structureForStudent,
  stampStudentsWithRouteFees,
  roundMoney,
  scaleMonthlyHeads,
  creditTowardMonthFee,
  applyAdvanceCreditToMonth,
} = require('../utils/feeHeads');
const { serializeOtherFeeBreakdown } = require('../utils/otherFeeSubtypes');

/**
 * Monthly fee generation (manual only — Fee Management “Generate” button).
 * Idempotent per month: skips if a SYSTEM monthly record already exists for the month.
 */
const generateMonthlyFeesForInstitution = async (instCode) => {
  const currentMonth = dayjs().format('YYYY-MM');
  const currentDate = dayjs();
  const dateStr = currentDate.format('DD/MM/YYYY');
  const timeStr = currentDate.format('HH:mm:ss');

  const result = {
    month: currentMonth,
    instutionId: instCode,
    academicYear: '',
    alreadyGenerated: false,
    generatedCount: 0,
    skippedCount: 0,
    errorCount: 0,
    totalMonthlyAmount: 0,
    errors: [],
  };

  if (!instCode) {
    result.errors.push({ message: 'Institution code is required' });
    return result;
  }

  const currentYearDoc = await AcademicYear.findOne({
    InstutionCode: instCode,
    Is_Current: true,
    Status: true,
  }).lean();

  const academicYearName = currentYearDoc?.Year_Name || '';
  result.academicYear = academicYearName;

  const existingForInst = await FeePayment.findOne({
    InstutionId: instCode,
    Month: currentMonth,
    FeeType: 'Monthly',
    PaymentMode: 'SYSTEM',
    AcademicYear: academicYearName,
  }).lean();

  if (existingForInst) {
    result.alreadyGenerated = true;
    return result;
  }

  const students = await Student.find({
    InstutionCode: instCode,
    Status: true,
  }).lean();

  if (!students.length) {
    return result;
  }

  await stampStudentsWithRouteFees(instCode, students);

  for (const s of students) {
    try {
      const className = s.Class;
      const section = s.Section || '';

      if (!className) {
        result.skippedCount += 1;
        continue;
      }

      let feeStructure = await FeeStructure.findOne({
        InstutionId: instCode,
        Class: className,
        Section: section,
      }).lean();

      if (!feeStructure) {
        feeStructure = await FeeStructure.findOne({
          InstutionId: instCode,
          Class: className,
        }).lean();
      }

      if (!feeStructure) {
        result.skippedCount += 1;
        continue;
      }
      feeStructure = structureForStudent(feeStructure, s);

      const fullMonthlyHeads = getMarkedMonthlyHeads(feeStructure);
      const monthlyAmount = fullMonthlyHeads.reduce((sum, h) => sum + h.amount, 0);
      const concessionAmount = Number(feeStructure.ConcessionMeta?.concessionAmount || 0);
      if (monthlyAmount <= 0 && concessionAmount <= 0) {
        result.skippedCount += 1;
        continue;
      }

      const studentPayments = await FeePayment.find({
        InstutionId: instCode,
        StudentId: s.Registration_Number,
        ...(academicYearName ? { AcademicYear: academicYearName } : {}),
      }).lean();

      if (isMonthAdvanceCovered(studentPayments, currentMonth)) {
        result.skippedCount += 1;
        continue;
      }

      const advanceCredit = roundMoney(Number(s.AdvanceFeeCredit || 0) || 0);
      const alreadyPaid = creditTowardMonthFee(studentPayments, feeStructure, currentMonth);
      const { creditApplied, netMonthly, surplus, nextCredit } = applyAdvanceCreditToMonth(
        monthlyAmount,
        alreadyPaid,
        advanceCredit
      );
      const monthlyHeads = scaleMonthlyHeads(fullMonthlyHeads, netMonthly).filter((h) => h.frequency === 'monthly');

      const dueContext = computeDueContext({
        structure: feeStructure,
        payments: studentPayments,
        month: currentMonth,
        academicYear: academicYearName,
        advanceCredit,
      });
      if (dueContext.monthlyDue <= 0 && concessionAmount <= 0 && creditApplied <= 0 && surplus <= 0) {
        result.skippedCount += 1;
        continue;
      }

      const monthlyHeadKeys = monthlyHeads.filter((h) => h.amount > 0).map((h) => h.key);
      const otherBreakdown = monthlyHeads
        .filter((h) => h.isOtherSubtype && h.amount > 0)
        .map((h) => ({
          key: h.key,
          name: h.label,
          amount: h.amount,
          frequency: 'monthly',
        }));
      const otherMonthlyTotal = otherBreakdown.reduce((sum, item) => sum + item.amount, 0);

      const getStandardMonthly = (key) => {
        const head = monthlyHeads.find((h) => h.key === key && !h.isOtherSubtype);
        return head ? head.amount : 0;
      };

      const previousMonthlyPending = getPreviousMonthlyPending(studentPayments, {
        structure: feeStructure,
        month: currentMonth,
        currentMonthDue: netMonthly,
        fallback: s.OutstandingAmount,
        advanceCredit,
      });
      const payable = computeStudentTotalPayable(feeStructure, studentPayments, {
        month: currentMonth,
        academicYear: academicYearName,
        storedOutstanding: s.OutstandingAmount,
        advanceCredit,
      });
      // Before this month's SYSTEM row exists, payable = previous pending + current month fee.
      const outstanding = payable.outstanding;

      await FeePayment.create({
        InstutionId: instCode,
        StudentId: s.Registration_Number,
        StudentName: `${s.First_Name || ''} ${s.Last_Name || ''}`.trim(),
        Class: className,
        TutionFee: String(getStandardMonthly('TutionFee')),
        LibraryFee: String(getStandardMonthly('LibraryFee')),
        ActivityFee: String(getStandardMonthly('ActivityFee')),
        ExamFee: String(getStandardMonthly('ExamFee')),
        UniformFee: String(getStandardMonthly('UniformFee')),
        ProspectusFee: String(getStandardMonthly('ProspectusFee')),
        AdmissionFee: String(getStandardMonthly('AdmissionFee')),
        TransportFee: String(getStandardMonthly('TransportFee')),
        OtherFee: String(otherMonthlyTotal),
        OtherFeeBreakdown: serializeOtherFeeBreakdown(otherBreakdown),
        SelectedFeeHeads: monthlyHeadKeys,
        PaidAmount: '0',
        PendingAmount: String(previousMonthlyPending),
        ScholarshipAmount: '0',
        ConcessionAmount: String(concessionAmount),
        AdvanceCreditApplied: String(creditApplied),
        AdvanceSurplusCreated: String(surplus),
        Month: currentMonth,
        AcademicYear: academicYearName,
        FeeType: 'Monthly',
        PaymentMode: 'SYSTEM',
        PaymentReference: '',
        Date: dateStr,
        Time: timeStr,
        Status: 'Pending',
      });

      s.AdvanceFeeCredit = String(nextCredit)
      s.OutstandingAmount = String(outstanding)
      await Student.updateOne(
        { _id: s._id },
        { AdvanceFeeCredit: s.AdvanceFeeCredit }
      )
      await refreshStudentOutstanding(instCode, s)
      cache.delete(`student:${s._id}`);
      const reg = String(s.Registration_Number || '').trim();
      if (reg) {
        cache.delete(`student-reg:${reg}`);
        cache.delete(`student-profile:${reg}`);
      }

      result.generatedCount += 1;
      result.totalMonthlyAmount += monthlyAmount;
    } catch (studentErr) {
      result.errorCount += 1;
      result.errors.push({
        studentId: s.Registration_Number,
        message: studentErr.message || 'Unknown error',
      });
      logger.error(
        `[MonthlyFeeJob] Error processing student ${s._id} for institution ${instCode}:`,
        studentErr
      );
    }
  }

  return result;
};

module.exports = {
  generateMonthlyFeesForInstitution,
};
