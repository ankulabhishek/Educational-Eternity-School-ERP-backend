const ClassModel = require('../models/classModel')
const Student = require('../models/studentModel')
const FeePayment = require('../models/feePaymentModel')
const { loadTeacherProfile, classTeacherMatches, isTeacherMarksUser } = require('../utils/teacherBatchScope')
const { paymentCountsAsPaid, isSystemMonthlyGeneration, toAmount } = require('../utils/feeHeads')

const norm = (value) => String(value || '').trim()
const same = (a, b) => Boolean(norm(a)) && Boolean(norm(b)) && norm(a).toLowerCase() === norm(b).toLowerCase()
const money = (value) => Math.round(toAmount(value) * 100) / 100

const loadClassTeacherClasses = async (user) => {
  const code = norm(user?.InstutionCode)
  if (!code || !isTeacherMarksUser(user)) return []
  const profile = await loadTeacherProfile(user)
  const classes = await ClassModel.find({ InstutionCode: code })
    .select('ClassCode ClassName ClassTeacher_Code ClassTeacher_Id ClassTeacher_Name')
    .lean()
  return classes
    .filter((row) => classTeacherMatches(profile, row))
    .map((row) => ({
      classCode: norm(row.ClassCode),
      className: norm(row.ClassName) || norm(row.ClassCode),
    }))
    .filter((row) => row.classCode)
    .sort((a, b) => a.className.localeCompare(b.className))
}

const studentInClass = (student, schoolClass) =>
  same(student.Class_Code, schoolClass.classCode) ||
  same(student.Class, schoolClass.className) ||
  same(student.Class, schoolClass.classCode)

const dayOf = (payment) => {
  const raw = payment?.createdAt || payment?.Date || payment?.Payment_Date
  const date = raw ? new Date(raw) : null
  if (!date || Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date)
}

const access = async (req, res) => {
  try {
    if (!isTeacherMarksUser(req.user)) {
      return res.status(403).json({ success: false, message: 'Only a class teacher can open class fees' })
    }
    const classes = await loadClassTeacherClasses(req.user)
    return res.json({
      success: true,
      data: { isClassTeacher: classes.length > 0, classes },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not check class teacher access' })
  }
}

const list = async (req, res) => {
  try {
    if (!isTeacherMarksUser(req.user)) {
      return res.status(403).json({ success: false, message: 'Only a class teacher can open class fees' })
    }
    const classes = await loadClassTeacherClasses(req.user)
    if (!classes.length) {
      return res.json({
        success: true,
        data: {
          isClassTeacher: false,
          classes: [],
          classCode: '',
          className: '',
          students: [],
          totals: { students: 0, paid: 0, pending: 0 },
        },
      })
    }
    const requested = norm(req.query.classCode)
    const selected = classes.find((row) => same(row.classCode, requested) || same(row.className, requested)) || classes[0]
    const students = await Student.find({ InstutionCode: norm(req.user.InstutionCode) })
      .select('First_Name Last_Name Registration_Number Class Class_Code Section SectionCode OutstandingAmount Status')
      .lean()
    const mine = students.filter((student) => student.Status !== false && studentInClass(student, selected))
    const regs = mine.map((student) => norm(student.Registration_Number)).filter(Boolean)
    const payments = regs.length
      ? await FeePayment.find({
          InstutionId: norm(req.user.InstutionCode),
          StudentId: { $in: regs },
        })
          .select('StudentId PaidAmount Status VerificationStatus PaymentMode FeeType Month Date createdAt Payment_Date')
          .lean()
      : []

    const paidBy = new Map()
    const recentBy = new Map()
    payments.forEach((payment) => {
      if (!paymentCountsAsPaid(payment) || isSystemMonthlyGeneration(payment)) return
      const amount = money(payment.PaidAmount)
      if (amount <= 0) return
      const reg = norm(payment.StudentId)
      paidBy.set(reg, money((paidBy.get(reg) || 0) + amount))
      const listFor = recentBy.get(reg) || []
      listFor.push({
        amount,
        mode: norm(payment.PaymentMode),
        feeType: norm(payment.FeeType),
        month: norm(payment.Month),
        date: dayOf(payment),
      })
      recentBy.set(reg, listFor)
    })

    const rows = mine
      .map((student) => {
        const reg = norm(student.Registration_Number)
        const paid = money(paidBy.get(reg) || 0)
        const pending = money(student.OutstandingAmount)
        const recent = (recentBy.get(reg) || []).sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 6)
        let status = 'Pending'
        if (pending <= 0 && paid > 0) status = 'Paid'
        else if (pending <= 0) status = 'Clear'
        else if (paid > 0) status = 'Partial'
        return {
          registrationNumber: reg,
          name: `${student.First_Name || ''} ${student.Last_Name || ''}`.trim() || reg,
          section: norm(student.Section) || norm(student.SectionCode),
          paid,
          pending,
          status,
          payments: recent,
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name))

    const totals = rows.reduce(
      (sum, row) => {
        sum.students += 1
        sum.paid = money(sum.paid + row.paid)
        sum.pending = money(sum.pending + row.pending)
        return sum
      },
      { students: 0, paid: 0, pending: 0 }
    )

    return res.json({
      success: true,
      data: {
        isClassTeacher: true,
        classes,
        classCode: selected.classCode,
        className: selected.className,
        students: rows,
        totals,
      },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not load class fees' })
  }
}

module.exports = { access, list }
