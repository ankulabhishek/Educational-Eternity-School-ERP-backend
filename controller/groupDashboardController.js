const Student = require('../models/studentModel')
const Teacher = require('../models/teacherModel')
const ClassModel = require('../models/classModel')
const FeePayment = require('../models/feePaymentModel')
const Instution = require('../models/InstutionModel')
const { TeacherSalary, TeacherSalaryPayment } = require('../models/teacherSalaryModel')
const {
  loadGroupForUser,
  institutionCodesForGroup,
  isManagement,
  isSuperAdmin,
} = require('../utils/schoolGroupAccess')
const {
  currentMonthKey,
  toAmount,
  isSystemMonthlyGeneration,
  paymentCountsAsPaid,
  billedPastMonthAmount,
  FEE_HEADS,
} = require('../utils/feeHeads')
const { parseOtherFeeBreakdown } = require('../utils/otherFeeSubtypes')

const money = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100

const sumByCode = (rows, key = '_id') => {
  const map = new Map()
  rows.forEach((row) => {
    const code = String(row[key] || '').trim()
    if (code) map.set(code, row)
  })
  return map
}

const summary = async (req, res) => {
  try {
    if (!isManagement(req.user) && !isSuperAdmin(req.user)) {
      return res.status(403).json({ success: false, message: 'Only Management can open this dashboard' })
    }
    const group = await loadGroupForUser(req.user)
    if (!group) {
      return res.status(404).json({
        success: false,
        message: 'No school group is assigned to this account. Ask Super Admin to add you to a group.',
      })
    }
    const codes = institutionCodesForGroup(group)
    const month = currentMonthKey()
    const schools = codes.length
      ? await Instution.find({ Instution_Id: { $in: codes } })
          .select('Instution_Id Instution_Name Status District State Email WebAccessBlocked MobileAccessBlocked')
          .lean()
      : []

    const [studentRows, teacherRows, classRows, payments] = await Promise.all([
      codes.length
        ? Student.aggregate([
            { $match: { InstutionCode: { $in: codes } } },
            {
              $group: {
                _id: '$InstutionCode',
                total: { $sum: 1 },
                active: {
                  $sum: { $cond: [{ $ne: ['$Status', false] }, 1, 0] },
                },
                outstanding: {
                  $sum: {
                    $convert: { input: '$OutstandingAmount', to: 'double', onError: 0, onNull: 0 },
                  },
                },
              },
            },
          ])
        : [],
      codes.length
        ? Teacher.aggregate([
            { $match: { InstutionCode: { $in: codes } } },
            { $group: { _id: '$InstutionCode', total: { $sum: 1 } } },
          ])
        : [],
      codes.length
        ? ClassModel.aggregate([
            { $match: { InstutionCode: { $in: codes } } },
            { $group: { _id: '$InstutionCode', total: { $sum: 1 } } },
          ])
        : [],
      codes.length
        ? FeePayment.find({
            InstutionId: { $in: codes },
            Month: month,
          })
            .select('InstutionId PaidAmount Status VerificationStatus PaymentMode FeeType Month')
            .lean()
        : [],
    ])

    const studentsBy = sumByCode(studentRows)
    const teachersBy = sumByCode(teacherRows)
    const classesBy = sumByCode(classRows)
    const collectedBy = new Map()
    payments.forEach((payment) => {
      if (!paymentCountsAsPaid(payment) || isSystemMonthlyGeneration(payment)) return
      const code = String(payment.InstutionId || '').trim()
      collectedBy.set(code, money((collectedBy.get(code) || 0) + toAmount(payment.PaidAmount)))
    })

    const schoolByCode = new Map(schools.map((school) => [String(school.Instution_Id), school]))
    const schoolSummaries = codes.map((code) => {
      const school = schoolByCode.get(code) || {}
      const students = studentsBy.get(code) || { total: 0, active: 0, outstanding: 0 }
      return {
        code,
        name: school.Instution_Name || code,
        status: school.Status === true,
        district: school.District || '',
        state: school.State || '',
        email: school.Email || '',
        students: students.total || 0,
        activeStudents: students.active || 0,
        teachers: teachersBy.get(code)?.total || 0,
        classes: classesBy.get(code)?.total || 0,
        collectedThisMonth: collectedBy.get(code) || 0,
        outstanding: money(students.outstanding || 0),
        webBlocked: school.WebAccessBlocked === true,
        mobileBlocked: school.MobileAccessBlocked === true,
      }
    })

    const totals = schoolSummaries.reduce(
      (acc, school) => {
        acc.schools += 1
        if (school.status) acc.activeSchools += 1
        acc.students += school.students
        acc.activeStudents += school.activeStudents
        acc.teachers += school.teachers
        acc.classes += school.classes
        acc.collectedThisMonth += school.collectedThisMonth
        acc.outstanding += school.outstanding
        return acc
      },
      {
        schools: 0,
        activeSchools: 0,
        students: 0,
        activeStudents: 0,
        teachers: 0,
        classes: 0,
        collectedThisMonth: 0,
        outstanding: 0,
      }
    )
    totals.collectedThisMonth = money(totals.collectedThisMonth)
    totals.outstanding = money(totals.outstanding)

    return res.json({
      success: true,
      data: {
        group: {
          name: group.GroupName,
          code: group.GroupCode,
          note: group.Note || '',
        },
        month,
        totals,
        schools: schoolSummaries,
      },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load group analytics' })
  }
}

const startOfDay = (date) => {
  const next = new Date(date)
  next.setHours(0, 0, 0, 0)
  return next
}

const paymentWhen = (payment) => {
  if (payment?.createdAt) {
    const date = new Date(payment.createdAt)
    if (!Number.isNaN(date.getTime())) return date
  }
  if (payment?.Date) {
    const date = new Date(payment.Date)
    if (!Number.isNaN(date.getTime())) return date
  }
  return null
}

const inRange = (when, from, to) => Boolean(when && when >= from && when <= to)

const schoolOverview = async (req, res) => {
  try {
    if (!isManagement(req.user) && !isSuperAdmin(req.user)) {
      return res.status(403).json({ success: false, message: 'Only Management can open this dashboard' })
    }
    const group = await loadGroupForUser(req.user)
    if (!group) {
      return res.status(404).json({
        success: false,
        message: 'No school group is assigned to this account.',
      })
    }
    const codes = institutionCodesForGroup(group)
    const schoolCode = String(req.params.code || '').trim()
    if (!schoolCode || !codes.includes(schoolCode)) {
      return res.status(403).json({ success: false, message: 'This school is not in your group' })
    }

    const school = await Instution.findOne({ Instution_Id: schoolCode })
      .select('Instution_Id Instution_Name Status District State Email Contact_Number Address')
      .lean()
    if (!school) {
      return res.status(404).json({ success: false, message: 'School not found' })
    }

    const [teachers, students, payments] = await Promise.all([
      Teacher.find({ InstutionCode: schoolCode })
        .select(
          'First_Name Last_Name Staff_Code Email Specialised_Subject Contact_Number Class_Name Qualification Experience joining_Date DOB Address State District Status'
        )
        .sort({ First_Name: 1 })
        .lean(),
      Student.find({ InstutionCode: schoolCode })
        .select(
          'First_Name Last_Name Registration_Number Class Section Email Father_Name Mother_Name Contact_Number Address Gender DOB OutstandingAmount Status UsesTransport'
        )
        .sort({ Class: 1, First_Name: 1 })
        .lean(),
      FeePayment.find({ InstutionId: schoolCode })
        .select(
          'StudentId Class PaidAmount Status VerificationStatus PaymentMode FeeType Month Date createdAt TutionFee LibraryFee ActivityFee ExamFee UniformFee ProspectusFee AdmissionFee TransportFee OtherFee ScholarshipAmount ConcessionAmount'
        )
        .lean(),
    ])

    const month = currentMonthKey()
    const now = new Date()
    const todayStart = startOfDay(now)
    const weekStart = startOfDay(new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000))
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
    const quarterStart = new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1)
    const halfYearStart = new Date(now.getFullYear(), now.getMonth() < 6 ? 0 : 6, 1)
    const yearStart = new Date(now.getFullYear(), 0, 1)
    const rangeEnd = new Date(now)
    rangeEnd.setHours(23, 59, 59, 999)

    const collected = { today: 0, week: 0, month: 0, quarter: 0, halfYear: 0, year: 0, all: 0 }
    const collectedByClass = new Map()
    const paidByStudent = new Map()
    const demandByStudent = new Map()
    const movements = []

    payments.forEach((payment) => {
      const reg = String(payment.StudentId || '').trim()
      if (isSystemMonthlyGeneration(payment, month) && reg && !demandByStudent.has(reg)) {
        demandByStudent.set(reg, money(billedPastMonthAmount(payment, toAmount(payment.PaidAmount))))
      }
      if (!paymentCountsAsPaid(payment) || isSystemMonthlyGeneration(payment)) return
      const amount = toAmount(payment.PaidAmount)
      if (amount <= 0) return
      const when = paymentWhen(payment)
      collected.all = money(collected.all + amount)
      if (inRange(when, todayStart, rangeEnd)) collected.today = money(collected.today + amount)
      if (inRange(when, weekStart, rangeEnd)) collected.week = money(collected.week + amount)
      if (inRange(when, monthStart, rangeEnd)) collected.month = money(collected.month + amount)
      if (inRange(when, quarterStart, rangeEnd)) collected.quarter = money(collected.quarter + amount)
      if (inRange(when, halfYearStart, rangeEnd)) collected.halfYear = money(collected.halfYear + amount)
      if (inRange(when, yearStart, rangeEnd)) collected.year = money(collected.year + amount)
      const className = String(payment.Class || '').trim() || 'Unassigned'
      collectedByClass.set(className, money((collectedByClass.get(className) || 0) + amount))
      if (reg) paidByStudent.set(reg, money((paidByStudent.get(reg) || 0) + amount))
      const payMonth = String(payment.Month || '').trim()
      const monthKey = /^\d{4}-\d{2}$/.test(payMonth)
        ? payMonth
        : when
          ? `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}`
          : ''
      movements.push({
        month: monthKey,
        className,
        studentId: reg,
        amount: money(amount),
        scholarship: money(toAmount(payment.ScholarshipAmount)),
        concession: money(toAmount(payment.ConcessionAmount)),
      })
    })

    const classMap = new Map()
    students.forEach((student) => {
      const className = String(student.Class || '').trim() || 'Unassigned'
      const section = String(student.Section || '').trim()
      const key = section ? `${className} — ${section}` : className
      if (!classMap.has(key)) {
        classMap.set(key, {
          key,
          className,
          section,
          students: 0,
          pending: 0,
          collected: collectedByClass.get(className) || 0,
        })
      }
      const row = classMap.get(key)
      row.students += 1
      row.pending = money(row.pending + toAmount(student.OutstandingAmount))
    })
    collectedByClass.forEach((amount, className) => {
      const hasClass = [...classMap.values()].some((row) => row.className === className)
      if (!hasClass) {
        classMap.set(className, {
          key: className,
          className,
          section: '',
          students: 0,
          pending: 0,
          collected: amount,
        })
      }
    })

    const classes = [...classMap.values()].sort((a, b) => a.key.localeCompare(b.key))
    const pendingTotal = money(students.reduce((sum, student) => sum + toAmount(student.OutstandingAmount), 0))
    const billed = money(collected.all + pendingTotal)
    const collectionRate = billed > 0 ? Math.round((collected.all / billed) * 1000) / 10 : 0

    const studentRows = students.map((student) => {
      const outstanding = money(toAmount(student.OutstandingAmount))
      const reg = String(student.Registration_Number || '').trim()
      const paid = paidByStudent.get(reg) || 0
      const demandGenerated = demandByStudent.has(reg)
      const generatedDemand = demandGenerated ? demandByStudent.get(reg) : 0
      let feeStatus = 'Pending'
      if (outstanding <= 0.009 && paid > 0) feeStatus = 'Paid'
      else if (outstanding <= 0.009) feeStatus = 'Clear'
      else if (paid > 0) feeStatus = 'Partial'
      return {
        registrationNumber: student.Registration_Number,
        firstName: student.First_Name,
        lastName: student.Last_Name,
        name: `${student.First_Name || ''} ${student.Last_Name || ''}`.trim(),
        className: student.Class || '',
        section: student.Section || '',
        email: student.Email || '',
        fatherName: student.Father_Name || '',
        motherName: student.Mother_Name || '',
        contact: student.Contact_Number || '',
        address: student.Address || '',
        gender: student.Gender || '',
        dob: student.DOB || '',
        usesTransport: Boolean(student.UsesTransport),
        active: student.Status !== false,
        outstanding,
        paid,
        generatedDemand,
        demandGenerated,
        demandMonth: month,
        feeStatus,
      }
    })

    const teacherRows = teachers.map((teacher) => ({
      staffCode: teacher.Staff_Code,
      firstName: teacher.First_Name,
      lastName: teacher.Last_Name,
      name: `${teacher.First_Name || ''} ${teacher.Last_Name || ''}`.trim(),
      email: teacher.Email || '',
      subject: teacher.Specialised_Subject || '',
      className: teacher.Class_Name || '',
      phone: teacher.Contact_Number || '',
      qualification: teacher.Qualification || '',
      experience: teacher.Experience || '',
      joiningDate: teacher.joining_Date || '',
      dob: teacher.DOB || '',
      address: teacher.Address || '',
      state: teacher.State || '',
      district: teacher.District || '',
      active: teacher.Status !== false,
    }))

    return res.json({
      success: true,
      data: {
        school: {
          code: school.Instution_Id,
          name: school.Instution_Name || school.Instution_Id,
          status: school.Status === true,
          district: school.District || '',
          state: school.State || '',
          email: school.Email || '',
          phone: school.Contact_Number || '',
          address: school.Address || '',
        },
        counts: {
          teachers: teacherRows.length,
          students: studentRows.length,
          activeStudents: studentRows.filter((row) => row.active).length,
          classes: classes.length,
        },
        teachers: teacherRows,
        students: studentRows,
        classes,
        fees: {
          asOf: month,
          collected,
          pendingTotal,
          billed,
          collectionRate,
          movements,
          periods: [
            { key: 'today', label: 'Today', amount: collected.today },
            { key: 'week', label: 'This week', amount: collected.week },
            { key: 'month', label: 'This month', amount: collected.month },
            { key: 'quarter', label: 'This quarter', amount: collected.quarter },
            { key: 'halfYear', label: 'Half year', amount: collected.halfYear },
            { key: 'year', label: 'This year', amount: collected.year },
            { key: 'all', label: 'All time', amount: collected.all },
          ],
        },
      },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load this school' })
  }
}

const schoolInGroup = async (req) => {
  if (!isManagement(req.user) && !isSuperAdmin(req.user)) {
    return { error: { status: 403, message: 'Only Management can open this dashboard' } }
  }
  const group = await loadGroupForUser(req.user)
  if (!group) {
    return { error: { status: 404, message: 'No school group is assigned to this account.' } }
  }
  const codes = institutionCodesForGroup(group)
  const schoolCode = String(req.params.code || '').trim()
  if (!schoolCode || !codes.includes(schoolCode)) {
    return { error: { status: 403, message: 'This school is not in your group' } }
  }
  return { schoolCode }
}

const paymentHeads = (payment) => {
  const extras = parseOtherFeeBreakdown(payment)
  const heads = FEE_HEADS.filter((head) => !(head.key === 'OtherFee' && extras.length)).map((head) => ({
    key: head.key,
    label: head.label,
    amount: money(toAmount(payment?.[head.key])),
  })).filter((head) => head.amount > 0)
  extras.forEach((item) => {
    const amount = money(toAmount(item.amount))
    if (amount <= 0) return
    heads.push({
      key: item.key || item.name || 'other',
      label: item.name || item.label || 'Other fee',
      amount,
    })
  })
  return heads
}

const studentFeeHistory = async (req, res) => {
  try {
    const scoped = await schoolInGroup(req)
    if (scoped.error) {
      return res.status(scoped.error.status).json({ success: false, message: scoped.error.message })
    }
    const reg = String(req.params.reg || '').trim()
    if (!reg) {
      return res.status(400).json({ success: false, message: 'Student registration number is required' })
    }

    const student = await Student.findOne({
      InstutionCode: scoped.schoolCode,
      Registration_Number: reg,
    })
      .select(
        'First_Name Last_Name Registration_Number Class Section OutstandingAmount AdvanceFeeCredit Status'
      )
      .lean()
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student not found in this school' })
    }

    const payments = await FeePayment.find({
      InstutionId: scoped.schoolCode,
      StudentId: reg,
    })
      .sort({ createdAt: -1 })
      .lean()

    const month = currentMonthKey()
    let paid = 0
    let scholarship = 0
    let concession = 0
    let generatedDemand = 0
    let demandGenerated = false

    const rows = payments.map((payment) => {
      const generated = isSystemMonthlyGeneration(payment)
      const heads = paymentHeads(payment)
      const calculated = generated
        ? money(billedPastMonthAmount(payment, toAmount(payment.PaidAmount)))
        : money(heads.reduce((sum, head) => sum + head.amount, 0) || toAmount(payment.PaidAmount))
      const paidAmount = generated ? 0 : money(toAmount(payment.PaidAmount))
      const scholarshipAmount = money(toAmount(payment.ScholarshipAmount))
      const concessionAmount = money(toAmount(payment.ConcessionAmount))
      if (!generated && paymentCountsAsPaid(payment)) {
        paid = money(paid + paidAmount)
        scholarship = money(scholarship + scholarshipAmount)
        concession = money(concession + concessionAmount)
      }
      if (generated && String(payment.Month || '').trim() === month) {
        demandGenerated = true
        generatedDemand = calculated
      }
      return {
        id: String(payment._id),
        kind: generated ? 'Generated demand' : payment.IsAdvancePayment ? 'Advance' : 'Payment',
        date: payment.Date || '',
        time: payment.Time || '',
        month: payment.Month || '',
        academicYear: payment.AcademicYear || '',
        feeType: payment.FeeType || '',
        paymentMode: generated ? 'Generated' : payment.PaymentMode || '',
        reference: payment.PaymentReference || '',
        status: payment.Status || '',
        collectionStatus: payment.CollectionStatus || '',
        calculated,
        paid: paidAmount,
        pendingAfter: money(toAmount(payment.PendingAmount)),
        scholarship: scholarshipAmount,
        concession: concessionAmount,
        heads,
        advance: Boolean(payment.IsAdvancePayment),
      }
    })

    return res.json({
      success: true,
      data: {
        student: {
          registrationNumber: student.Registration_Number,
          name: `${student.First_Name || ''} ${student.Last_Name || ''}`.trim(),
          className: student.Class || '',
          section: student.Section || '',
          outstanding: money(toAmount(student.OutstandingAmount)),
          paid,
          scholarship,
          concession,
          generatedDemand,
          demandGenerated,
          demandMonth: month,
          advanceCredit: money(toAmount(student.AdvanceFeeCredit)),
        },
        payments: rows,
      },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load payment history' })
  }
}

const salaryMonthKey = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
  })
    .format(new Date())
    .slice(0, 7)

const addSalaryMonths = (month, count) => {
  const [year, mon] = String(month).split('-').map(Number)
  const date = new Date(Date.UTC(year, mon - 1 + count, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}

const salaryMonthsFrom = (start, end) => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(start || '')) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(end || '')) || start > end) {
    return []
  }
  const months = []
  let cursor = start
  while (cursor <= end && months.length < 240) {
    months.push(cursor)
    cursor = addSalaryMonths(cursor, 1)
  }
  return months
}

const salarySummary = (structure, payments, asOf) => {
  if (!structure) {
    return {
      defined: false,
      monthlyNet: 0,
      currentMonthDue: 0,
      currentMonthPaid: 0,
      currentMonthPending: 0,
      previousPending: 0,
      totalDue: 0,
      months: [],
    }
  }
  const paid = new Map()
  payments.forEach((payment) => {
    const month = payment.Month
    paid.set(month, money((paid.get(month) || 0) + money(payment.PaidAmount)))
  })
  const months = salaryMonthsFrom(structure.EffectiveFrom, asOf).map((month) => {
    const due = money(structure.MonthlyNet)
    const paidAmount = money(paid.get(month) || 0)
    const pending = money(Math.max(0, due - paidAmount))
    return {
      month,
      due,
      paid: paidAmount,
      pending,
      status: pending === 0 ? 'Paid' : paidAmount > 0 ? 'Partial' : 'Pending',
    }
  })
  const current = months.find((row) => row.month === asOf) || { due: 0, paid: 0, pending: 0 }
  const previousPending = money(months.filter((row) => row.month < asOf).reduce((sum, row) => sum + row.pending, 0))
  return {
    defined: true,
    monthlyNet: money(structure.MonthlyNet),
    currentMonthDue: money(current.due),
    currentMonthPaid: money(current.paid),
    currentMonthPending: money(current.pending),
    previousPending,
    totalDue: money(previousPending + current.pending),
    months,
  }
}

const publicSalaryPayment = (payment) => ({
  id: String(payment._id),
  teacherMemberId: payment.TeacherMemberId,
  teacherName: payment.TeacherName,
  designation: payment.Designation || '',
  month: payment.Month || '',
  receiptNo: payment.ReceiptNo || '',
  salaryDue: money(payment.SalaryDue),
  paidAmount: money(payment.PaidAmount),
  monthPaidAfter: money(payment.MonthPaidAfter),
  monthBalanceAfter: money(payment.MonthBalanceAfter),
  paymentDate: payment.PaymentDate || '',
  paymentMode: payment.PaymentMode || '',
  reference: payment.Reference || '',
  note: payment.Note || '',
  paidByName: payment.PaidByName || '',
  basic: money(payment.Basic),
  hra: money(payment.HRA),
  specialAllowance: money(payment.SpecialAllowance),
  otherAllowance: money(payment.OtherAllowance),
  bonus: money(payment.Bonus),
  providentFund: money(payment.ProvidentFund),
  professionalTax: money(payment.ProfessionalTax),
  tds: money(payment.Tds),
  otherDeduction: money(payment.OtherDeduction),
  monthlyGross: money(payment.MonthlyGross),
  monthlyDeduction: money(payment.MonthlyDeduction),
  monthlyNet: money(payment.MonthlyNet),
})

const schoolSalary = async (req, res) => {
  try {
    const scoped = await schoolInGroup(req)
    if (scoped.error) {
      return res.status(scoped.error.status).json({ success: false, message: scoped.error.message })
    }
    const asOf = salaryMonthKey()
    const [teachers, structures, payments] = await Promise.all([
      Teacher.find({ InstutionCode: scoped.schoolCode })
        .select('First_Name Last_Name Staff_Code Email Specialised_Subject Contact_Number Class_Name joining_Date Status')
        .sort({ First_Name: 1 })
        .lean(),
      TeacherSalary.find({ InstutionCode: scoped.schoolCode }).lean(),
      TeacherSalaryPayment.find({ InstutionCode: scoped.schoolCode }).sort({ PaymentDate: -1, createdAt: -1 }).lean(),
    ])
    const structureByTeacher = new Map(structures.map((row) => [row.TeacherMemberId, row]))
    const paymentsByTeacher = new Map()
    payments.forEach((payment) => {
      const id = payment.TeacherMemberId
      if (!paymentsByTeacher.has(id)) paymentsByTeacher.set(id, [])
      paymentsByTeacher.get(id).push(payment)
    })

    const rows = teachers.map((teacher) => {
      const structure = structureByTeacher.get(teacher.Staff_Code)
      const teacherPayments = paymentsByTeacher.get(teacher.Staff_Code) || []
      const summary = salarySummary(structure, teacherPayments, asOf)
      return {
        staffCode: teacher.Staff_Code,
        name: `${teacher.First_Name || ''} ${teacher.Last_Name || ''}`.trim(),
        email: teacher.Email || '',
        phone: teacher.Contact_Number || '',
        subject: teacher.Specialised_Subject || '',
        className: teacher.Class_Name || '',
        joiningDate: teacher.joining_Date || structure?.JoiningDate || '',
        active: teacher.Status !== false,
        defined: summary.defined,
        designation: structure?.Designation || 'Teacher',
        effectiveFrom: structure?.EffectiveFrom || '',
        basic: money(structure?.Basic),
        hra: money(structure?.HRA),
        specialAllowance: money(structure?.SpecialAllowance),
        otherAllowance: money(structure?.OtherAllowance),
        bonus: money(structure?.Bonus),
        providentFund: money(structure?.ProvidentFund),
        professionalTax: money(structure?.ProfessionalTax),
        tds: money(structure?.Tds),
        otherDeduction: money(structure?.OtherDeduction),
        monthlyGross: money(structure?.MonthlyGross),
        monthlyDeduction: money(structure?.MonthlyDeduction),
        monthlyNet: summary.monthlyNet,
        bankName: structure?.BankName || '',
        accountHolder: structure?.AccountHolder || '',
        accountNumber: structure?.AccountNumber || '',
        ifsc: structure?.Ifsc || '',
        branchName: structure?.BranchName || '',
        upiId: structure?.UpiId || '',
        panNumber: structure?.PanNumber || '',
        note: structure?.Note || '',
        previousPending: summary.previousPending,
        currentMonthDue: summary.currentMonthDue,
        currentMonthPaid: summary.currentMonthPaid,
        currentMonthPending: summary.currentMonthPending,
        totalDue: summary.totalDue,
        paymentCount: teacherPayments.length,
        paidTotal: money(teacherPayments.reduce((sum, payment) => sum + money(payment.PaidAmount), 0)),
        months: summary.months,
        payments: teacherPayments.map(publicSalaryPayment),
      }
    })

    const paidTotal = money(payments.reduce((sum, payment) => sum + money(payment.PaidAmount), 0))
    const totals = rows.reduce(
      (sum, row) => ({
        teachers: sum.teachers + 1,
        withStructure: sum.withStructure + (row.defined ? 1 : 0),
        monthlyPayroll: money(sum.monthlyPayroll + row.monthlyNet),
        previousPending: money(sum.previousPending + row.previousPending),
        currentMonthPending: money(sum.currentMonthPending + row.currentMonthPending),
        pendingTotal: money(sum.pendingTotal + row.totalDue),
      }),
      {
        teachers: 0,
        withStructure: 0,
        monthlyPayroll: 0,
        previousPending: 0,
        currentMonthPending: 0,
        pendingTotal: 0,
      }
    )
    totals.paymentCount = payments.length
    totals.paidTotal = paidTotal
    totals.month = asOf

    return res.json({
      success: true,
      data: {
        month: asOf,
        totals,
        teachers: rows,
        payments: payments.map(publicSalaryPayment),
      },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load teacher salary' })
  }
}

const groupAnalyser = async (req, res) => {
  try {
    if (!isManagement(req.user) && !isSuperAdmin(req.user)) {
      return res.status(403).json({ success: false, message: 'Only Management can open this dashboard' })
    }
    const group = await loadGroupForUser(req.user)
    if (!group) {
      return res.status(404).json({
        success: false,
        message: 'No school group is assigned to this account.',
      })
    }
    const codes = institutionCodesForGroup(group)
    const asOf = salaryMonthKey()
    const [schools, studentRows, teacherRows, feePayments, structures, salaryPays] = await Promise.all([
      codes.length
        ? Instution.find({ Instution_Id: { $in: codes } })
            .select('Instution_Id Instution_Name Status District State')
            .lean()
        : [],
      codes.length
        ? Student.aggregate([
            { $match: { InstutionCode: { $in: codes } } },
            {
              $group: {
                _id: '$InstutionCode',
                total: { $sum: 1 },
                outstanding: {
                  $sum: { $convert: { input: '$OutstandingAmount', to: 'double', onError: 0, onNull: 0 } },
                },
              },
            },
          ])
        : [],
      codes.length
        ? Teacher.aggregate([
            { $match: { InstutionCode: { $in: codes } } },
            { $group: { _id: '$InstutionCode', total: { $sum: 1 } } },
          ])
        : [],
      codes.length
        ? FeePayment.find({ InstutionId: { $in: codes } })
            .select(
              'InstutionId PaidAmount Status VerificationStatus PaymentMode FeeType Month Date createdAt ScholarshipAmount ConcessionAmount'
            )
            .lean()
        : [],
      codes.length ? TeacherSalary.find({ InstutionCode: { $in: codes } }).lean() : [],
      codes.length
        ? TeacherSalaryPayment.find({ InstutionCode: { $in: codes } })
            .select('InstutionCode TeacherMemberId Month PaidAmount')
            .lean()
        : [],
    ])

    const studentsBy = sumByCode(studentRows)
    const teachersBy = sumByCode(teacherRows)
    const schoolByCode = new Map(schools.map((school) => [String(school.Instution_Id), school]))

    const fees = []
    feePayments.forEach((payment) => {
      if (!paymentCountsAsPaid(payment) || isSystemMonthlyGeneration(payment)) return
      const amount = toAmount(payment.PaidAmount)
      if (amount <= 0) return
      const when = paymentWhen(payment)
      const payMonth = String(payment.Month || '').trim()
      const monthKey = /^\d{4}-\d{2}$/.test(payMonth)
        ? payMonth
        : when
          ? `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}`
          : ''
      fees.push({
        schoolCode: String(payment.InstutionId || '').trim(),
        month: monthKey,
        amount: money(amount),
        scholarship: money(toAmount(payment.ScholarshipAmount)),
        concession: money(toAmount(payment.ConcessionAmount)),
      })
    })

    const pays = salaryPays.map((payment) => ({
      schoolCode: String(payment.InstutionCode || '').trim(),
      teacherMemberId: payment.TeacherMemberId,
      month: payment.Month || '',
      amount: money(payment.PaidAmount),
    }))

    const paysByTeacher = new Map()
    salaryPays.forEach((payment) => {
      const key = `${payment.InstutionCode}::${payment.TeacherMemberId}`
      if (!paysByTeacher.has(key)) paysByTeacher.set(key, [])
      paysByTeacher.get(key).push(payment)
    })

    const ledger = []
    structures.forEach((structure) => {
      const summary = salarySummary(
        structure,
        paysByTeacher.get(`${structure.InstutionCode}::${structure.TeacherMemberId}`) || [],
        asOf
      )
      summary.months.forEach((item) => {
        ledger.push({
          schoolCode: String(structure.InstutionCode || '').trim(),
          month: item.month,
          due: item.due,
          paid: item.paid,
          pending: item.pending,
        })
      })
    })

    const schoolList = codes.map((code) => {
      const school = schoolByCode.get(code) || {}
      const students = studentsBy.get(code) || { total: 0, outstanding: 0 }
      return {
        code,
        name: school.Instution_Name || code,
        status: school.Status === true,
        district: school.District || '',
        state: school.State || '',
        students: students.total || 0,
        teachers: teachersBy.get(code)?.total || 0,
        outstanding: money(students.outstanding || 0),
      }
    })

    return res.json({
      success: true,
      data: {
        asOf,
        schools: schoolList,
        fees,
        salaryPays: pays,
        salaryLedger: ledger,
      },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load group analyser' })
  }
}

const groupFeatures = async (req, res) => {
  try {
    if (!isManagement(req.user) && !isSuperAdmin(req.user)) {
      return res.status(403).json({ success: false, message: 'Only Management can open this dashboard' })
    }
    const group = await loadGroupForUser(req.user)
    if (!group) {
      return res.status(404).json({
        success: false,
        message: 'No school group is assigned to this account. Ask Super Admin to add you to a group.',
      })
    }
    const codes = institutionCodesForGroup(group)
    const schools = codes.length
      ? await Instution.find({ Instution_Id: { $in: codes } })
          .select('Instution_Id Instution_Name Status District State')
          .lean()
      : []
    const schoolRows = codes.map((code) => {
      const school = schools.find((row) => String(row.Instution_Id || '').trim() === code) || {}
      return {
        code,
        name: school.Instution_Name || code,
        status: school.Status === true,
      }
    })
    const { buildFeatureUsage } = require('../utils/erpFeatureUsage')
    const { ERP_FEATURE_GROUPS } = require('../utils/erpFeatureCatalog')
    const features = await buildFeatureUsage(codes, schoolRows)
    const used = features.filter((item) => item.used).length
    return res.json({
      success: true,
      data: {
        group: { name: group.GroupName, code: group.GroupCode },
        schools: schoolRows,
        used,
        unused: features.length - used,
        total: features.length,
        groups: ERP_FEATURE_GROUPS,
        features,
      },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load ERP features' })
  }
}

module.exports = { summary, schoolOverview, studentFeeHistory, schoolSalary, groupAnalyser, groupFeatures }
