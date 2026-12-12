/**
 * Outstanding / baki must be the same number everywhere:
 * unpaid previous monthly months + unpaid current-month monthly fee.
 * Yearly heads never enter outstanding.
 *
 * Run: node scripts/verifyFeePendingCalc.js
 */
const {
  computeStudentTotalPayable,
  computeTotalMonthlyOutstanding,
  computeDueContext,
  structureForStudent,
  studentOutstandingFigures,
  getPreviousMonthlyPending,
  applyAdvanceCreditToMonth,
  monthlyLedgerSurplus,
} = require('../utils/feeHeads')

const structure = {
  TutionFee: 4000,
  TutionFeeFrequency: 'monthly',
  LibraryFee: 1000,
  LibraryFeeFrequency: 'monthly',
  ActivityFee: 0,
  ExamFee: 2000,
  ExamFeeFrequency: 'yearly',
  UniformFee: 1500,
  UniformFeeFrequency: 'yearly',
  ProspectusFee: 0,
  AdmissionFee: 0,
  TransportFee: 0,
}

const monthly = 5000
const yearly = 3500

const systemRow = (month, id = `sys-${month}`) => ({
  _id: id,
  PaymentMode: 'SYSTEM',
  FeeType: 'Monthly',
  Month: month,
  Status: 'Pending',
  PaidAmount: '0',
  SelectedFeeHeads: ['TutionFee', 'LibraryFee'],
})

const paidMonthly = (month, amount, extra = {}) => ({
  _id: `pay-${month}-${amount}`,
  Status: 'Success',
  VerificationStatus: 'Approved',
  PaymentMode: 'Cash',
  FeeType: extra.FeeType || 'Monthly',
  Month: month,
  PaidAmount: String(amount),
  TutionFee: extra.TutionFee != null ? String(extra.TutionFee) : '4000',
  LibraryFee: extra.LibraryFee != null ? String(extra.LibraryFee) : '1000',
  ExamFee: extra.ExamFee != null ? String(extra.ExamFee) : '0',
  UniformFee: extra.UniformFee != null ? String(extra.UniformFee) : '0',
  SelectedFeeHeads: extra.heads || ['TutionFee', 'LibraryFee'],
  ScholarshipAmount: '0',
  ConcessionAmount: '0',
  ...extra,
})

const assertEq = (label, actual, expected) => {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`)
  }
}

const payable = (payments, month, stored = 0) =>
  computeStudentTotalPayable(structure, payments, {
    month,
    storedOutstanding: stored,
  })

// 1. No payments, stored 0 → only current month monthly
{
  const p = payable([], '2026-06', 0)
  assertEq('fresh student current due', p.outstanding, monthly)
  assertEq('fresh student arrears', p.arrears, 0)
}

// 2. Inflated stored (yearly leaked) after generation must not win over ledger
{
  const payments = [systemRow('2026-04'), systemRow('2026-05'), systemRow('2026-06')]
  const stored = monthly * 3 + yearly
  const p = payable(payments, '2026-06', stored)
  const ledger = computeTotalMonthlyOutstanding(structure, payments, { month: '2026-06' })
  assertEq('inflated stored matches ledger', p.outstanding, ledger.outstanding)
  assertEq('three unpaid months', p.outstanding, monthly * 3)
  assertEq('yearly not in baki', p.outstanding, 15000)
}

// 3. Math.max(stored, ledger) regression: stored higher than ledger
{
  const payments = [systemRow('2026-06')]
  const p = payable(payments, '2026-06', monthly + yearly)
  assertEq('do not keep yearly in current-only stored', p.outstanding, monthly)
}

// 4. Total due typed on the student is previous pending, added to this month
{
  const p = payable([], '2026-06', 2000)
  assertEq('student total due is arrears', p.arrears, 2000)
  assertEq('student total due plus current month', p.outstanding, monthly + 2000)
}

// 5. After generation, saved total (opening + current month) stays opening + current month
{
  const p = payable([systemRow('2026-06')], '2026-06', 2000 + monthly)
  assertEq('opening remains after this month is generated', p.arrears, 2000)
  assertEq('generated month keeps opening plus current', p.outstanding, monthly + 2000)
}

// 6. Pay this month, previous unpaid months remain
{
  const payments = [
    systemRow('2026-04'),
    systemRow('2026-05'),
    systemRow('2026-06'),
    paidMonthly('2026-06', monthly),
  ]
  const p = payable(payments, '2026-06', monthly * 2)
  assertEq('after paying June, April+May remain', p.outstanding, monthly * 2)
  assertEq('June current due cleared', p.currentMonthDue, 0)
}

// 7. Collect-fee previous arrears === outstanding − current
{
  const payments = [systemRow('2026-05'), systemRow('2026-06')]
  const p = payable(payments, '2026-06', 0)
  const prev = getPreviousMonthlyPending(payments, {
    structure,
    month: '2026-06',
    fallback: 0,
    currentMonthDue: monthly,
  })
  assertEq('collect previous arrears', prev, p.arrears)
  assertEq('collect previous is one month', prev, monthly)
  assertEq('total due is arrears + current', p.outstanding, prev + p.currentMonthDue)
}

// 8. Paying yearly only does not reduce monthly baki
{
  const payments = [
    systemRow('2026-06'),
    paidMonthly('2026-06', yearly, {
      heads: ['ExamFee', 'UniformFee'],
      FeeType: 'Yearly',
      TutionFee: '0',
      LibraryFee: '0',
      ExamFee: '2000',
      UniformFee: '1500',
    }),
  ]
  const p = payable(payments, '2026-06', monthly)
  assertEq('yearly collection leaves monthly due', p.outstanding, monthly)
}

// 9. Collecting this month keeps the student total due; collecting pending clears it
{
  const openingStored = 2000
  const cashMonth = paidMonthly('2026-06', monthly)
  const afterMonth = computeStudentTotalPayable(structure, [cashMonth], {
    month: '2026-06',
    storedOutstanding: openingStored + monthly,
    settlePayment: cashMonth,
  })
  assertEq('paying this month leaves student total due', afterMonth.outstanding, openingStored)

  const cashAll = paidMonthly('2026-06', monthly + openingStored, {
    heads: ['TutionFee', 'LibraryFee', 'PendingFee'],
    PaidAmount: String(monthly + openingStored),
  })
  const afterAll = computeStudentTotalPayable(structure, [cashAll], {
    month: '2026-06',
    storedOutstanding: openingStored + monthly,
    settlePayment: cashAll,
  })
  assertEq('paying pending clears student total due', afterAll.outstanding, 0)
}

// 10. Nothing collected: the whole previous month becomes next month's outstanding
{
  const payments = [systemRow('2026-05', 'sys-may')]
  payments[0].TutionFee = '4000'
  payments[0].LibraryFee = '1000'
  const p = payable(payments, '2026-06', 0)
  assertEq('unpaid previous month is outstanding', p.arrears, monthly)
  assertEq('next month adds a new fee', p.outstanding, monthly * 2)
}

// 11. Partial payment leaves only the unpaid part
{
  const payments = [
    systemRow('2026-06', 'sys-june'),
    paidMonthly('2026-06', 2000, { TutionFee: '4000', LibraryFee: '1000' }),
  ]
  payments[0].TutionFee = '4000'
  payments[0].LibraryFee = '1000'
  const p = payable(payments, '2026-06', 0)
  assertEq('partial payment current due', p.currentMonthDue, 3000)
  assertEq('partial payment outstanding', p.outstanding, 3000)
}

// 12. Advance credit reduces this month, and a full credit makes it zero
{
  const half = payable([], '2026-06', 0)
  const withCredit = computeStudentTotalPayable(structure, [], {
    month: '2026-06',
    storedOutstanding: 0,
    advanceCredit: 2000,
  })
  assertEq('no credit current due', half.currentMonthDue, monthly)
  assertEq('partial advance leaves the remainder', withCredit.currentMonthDue, monthly - 2000)
  const covered = computeStudentTotalPayable(structure, [], {
    month: '2026-06',
    storedOutstanding: 0,
    advanceCredit: monthly,
  })
  assertEq('advance that covers the month bills zero', covered.currentMonthDue, 0)
  assertEq('covered month does not create outstanding', covered.outstanding, 0)
}

// 13. A generated bill already reduced by credit is not reduced again
{
  const row = systemRow('2026-06', 'sys-credit')
  row.TutionFee = '2400'
  row.LibraryFee = '600'
  row.AdvanceCreditApplied = '2000'
  const p = computeStudentTotalPayable(structure, [row], {
    month: '2026-06',
    storedOutstanding: 0,
    advanceCredit: 2000,
  })
  assertEq('credit already on the bill is not applied twice', p.currentMonthDue, 3000)
}

// 14. A zero generated bill stays zero even if credit remains for a later month
{
  const row = systemRow('2026-06', 'sys-zero')
  row.TutionFee = '0'
  row.LibraryFee = '0'
  row.ActivityFee = '0'
  row.ExamFee = '0'
  row.UniformFee = '0'
  row.ProspectusFee = '0'
  row.AdmissionFee = '0'
  row.TransportFee = '0'
  row.OtherFee = '0'
  row.AdvanceCreditApplied = '5000'
  const p = computeStudentTotalPayable(structure, [row], {
    month: '2026-06',
    storedOutstanding: 0,
    advanceCredit: 2000,
  })
  assertEq('fully credited month bills zero', p.currentMonthDue, 0)
  assertEq('leftover credit is not used again on the same month', p.outstanding, 0)
}

// 15. Unpaid transport on a generated bill is part of the next outstanding
{
  const row = systemRow('2026-05', 'sys-transport')
  row.TutionFee = '4000'
  row.LibraryFee = '1000'
  row.TransportFee = '800'
  const withTransport = {
    ...structure,
    TransportFee: 800,
    TransportFeeFrequency: 'monthly',
  }
  const p = computeStudentTotalPayable(withTransport, [row], {
    month: '2026-06',
    storedOutstanding: 0,
  })
  assertEq('previous transport stays in outstanding', p.arrears, 5800)
  assertEq('this month adds its own transport', p.outstanding, 5800 + 5800)
}

// 16. Advance credit applied when the month is generated
{
  const covered = applyAdvanceCreditToMonth(5000, 0, 5000)
  assertEq('credit that covers the month leaves zero', covered.netMonthly, 0)
  assertEq('covering credit is used up', covered.nextCredit, 0)
  const partial = applyAdvanceCreditToMonth(5000, 0, 2000)
  assertEq('partial credit leaves only the remainder', partial.netMonthly, 3000)
  assertEq('partial credit is used up', partial.nextCredit, 0)
  const cashFirst = applyAdvanceCreditToMonth(5000, 4000, 2000)
  assertEq('cash plus credit clears the month', cashFirst.netMonthly, 4000)
  assertEq('unused credit stays for later', cashFirst.nextCredit, 1000)
  const overpay = applyAdvanceCreditToMonth(5000, 6000, 0)
  assertEq('overpay does not increase the bill', overpay.netMonthly, 5000)
  assertEq('overpay becomes later credit', overpay.nextCredit, 1000)
}

// 17. Extra cash after a generated bill is surplus, a partial payment is not
{
  const receipt = paidMonthly('2026-06', 6000)
  assertEq('overpay surplus', monthlyLedgerSurplus(5000, 0, receipt, structure), 1000)
  const partialPay = paidMonthly('2026-06', 2000)
  assertEq('partial payment has no surplus', monthlyLedgerSurplus(5000, 3000, partialPay, structure), 0)
}

// 18. A student with transport is billed that route fee. A student without it is not.
{
  const rider = structureForStudent(structure, { UsesTransport: true, TransportMonthlyFee: '800' })
  const walker = structureForStudent(structure, { UsesTransport: false, TransportMonthlyFee: '800' })
  const riderDue = computeStudentTotalPayable(rider, [], { month: '2026-06', storedOutstanding: 0 })
  const walkerDue = computeStudentTotalPayable(walker, [], { month: '2026-06', storedOutstanding: 0 })
  assertEq('transport is added to the monthly total', riderDue.currentMonthDue, monthly + 800)
  assertEq('transport is added to the amount due', riderDue.outstanding, monthly + 800)
  assertEq('no transport means no transport fee', walkerDue.currentMonthDue, monthly)
  const generated = systemRow('2026-06', 'sys-no-transport')
  generated.TutionFee = '4000'
  generated.LibraryFee = '1000'
  generated.TransportFee = '0'
  const afterAssign = computeStudentTotalPayable(rider, [generated], {
    month: '2026-06',
    storedOutstanding: 0,
  })
  assertEq('route fee is added even after the month was generated', afterAssign.currentMonthDue, monthly + 800)
}

// 19. Once previous pending is known, a monthly-fee change updates the student total
{
  const first = studentOutstandingFigures(
    { OutstandingAmount: '2000' },
    structure,
    [],
    { month: '2026-06' }
  )
  assertEq('previous pending stays', first.opening, 2000)
  assertEq('first total adds this month', first.outstanding, monthly + 2000)
  const rider = structureForStudent(structure, { UsesTransport: true, TransportMonthlyFee: '800' })
  const after = studentOutstandingFigures(
    { OutstandingAmount: String(first.outstanding), OpeningBalance: String(first.opening) },
    rider,
    [],
    { month: '2026-06' }
  )
  assertEq('transport increases the saved total', after.outstanding, monthly + 2000 + 800)
  assertEq('previous pending is not lost', after.opening, 2000)
}

// 20. Concession reduces demand, generated month, and student total due
{
  const concessioned = structureForStudent(structure, {
    FeeConcession: {
      Heads: [{ FeeKey: 'TutionFee', Mode: 'amount', Value: 1000 }],
      TotalMode: 'none',
      TotalValue: 0,
      Active: true,
    },
  })
  assertEq('tuition after concession', Number(concessioned.TutionFee), 3000)
  assertEq('concession amount on structure', concessioned.ConcessionMeta.concessionAmount, 1000)
  const demand = computeStudentTotalPayable(concessioned, [], {
    month: '2026-06',
    storedOutstanding: 0,
  })
  assertEq('demand current month after concession', demand.currentMonthDue, 4000)
  assertEq('demand total after concession', demand.outstanding, 4000)

  const staleBill = systemRow('2026-06', 'sys-stale-concession')
  staleBill.TutionFee = '4000'
  staleBill.LibraryFee = '1000'
  const stale = computeStudentTotalPayable(concessioned, [staleBill], {
    month: '2026-06',
    storedOutstanding: 0,
  })
  assertEq('stale generated bill still takes concession', stale.currentMonthDue, 4000)

  const netBill = systemRow('2026-06', 'sys-net-concession')
  netBill.TutionFee = '3000'
  netBill.LibraryFee = '1000'
  netBill.ConcessionAmount = '1000'
  const synced = computeStudentTotalPayable(concessioned, [netBill], {
    month: '2026-06',
    storedOutstanding: 0,
  })
  assertEq('synced generated bill matches concession', synced.currentMonthDue, 4000)

  const figures = studentOutstandingFigures(
    { OutstandingAmount: '0', OpeningBalance: '0' },
    concessioned,
    [netBill],
    { month: '2026-06' }
  )
  assertEq('student total field after concession', figures.outstanding, 4000)
}

console.log('Fee outstanding / baki scenarios passed')
