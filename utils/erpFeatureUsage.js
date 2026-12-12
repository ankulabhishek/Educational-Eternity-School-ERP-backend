const Student = require('../models/studentModel')
const Teacher = require('../models/teacherModel')
const ClassModel = require('../models/classModel')
const User = require('../models/User')
const FeePayment = require('../models/feePaymentModel')
const FeeStructure = require('../models/feeStructureModel')
const FeeConcession = require('../models/feeConcessionModel')
const { TeacherSalary, TeacherSalaryPayment } = require('../models/teacherSalaryModel')
const AttendanceRecord = require('../models/attendenceRecordModel')
const TeacherAttendance = require('../models/teacherAttendanceModel')
const SchoolLeave = require('../models/schoolLeaveModel')
const Timetable = require('../models/timetableModel')
const ClassSchedule = require('../models/classScheduleNewModel')
const Holiday = require('../models/holidayModel')
const Announcement = require('../models/announcementModel')
const Admission = require('../models/admissionModel')
const Inquiry = require('../models/admissionInquaryModel')
const { Homework } = require('../models/homeworkModel')
const { SchoolAssignment } = require('../models/assignmentModel')
const ExamSchedule = require('../models/examScheduleModel')
const ExamSubjectMarks = require('../models/examSubjectMarksModel')
const StudentMarksheet = require('../models/studentMarksheetModel')
const { OnlineExam, OnlineExamQuestion } = require('../models/onlineExamModel')
const { Vehicle, TransportRoute, StudentTransport } = require('../models/transportModel')
const { HostelRoom, HostelAllocation } = require('../models/hostelModel')
const { LibraryBook, LibraryTransaction } = require('../models/libraryModel')
const { StoreItem, StoreSale } = require('../models/storeModel')
const { InventoryItem } = require('../models/inventoryModel')
const SlcCertificate = require('../models/slcCertificateModel')
const StudyChat = require('../models/studyChatModel')
const WhatsAppLog = require('../models/whatsappLogModel')
const { AcademicYear } = require('../models/academicYearModel')
const { ERP_FEATURES } = require('./erpFeatureCatalog')

const emptyMap = () => new Map()

const countBy = async (Model, field, codes, extra = {}) => {
  if (!codes.length || !Model) return emptyMap()
  try {
    const rows = await Model.aggregate([
      { $match: { [field]: { $in: codes }, ...extra } },
      { $group: { _id: `$${field}`, n: { $sum: 1 } } },
    ])
    return new Map(rows.map((row) => [String(row._id || '').trim(), row.n || 0]))
  } catch {
    return emptyMap()
  }
}

const mergeMaps = (...maps) => {
  const out = emptyMap()
  maps.forEach((map) => {
    ;(map || emptyMap()).forEach((n, code) => {
      if (!code) return
      out.set(code, (out.get(code) || 0) + Number(n || 0))
    })
  })
  return out
}

const countFeeCollection = async (codes) => {
  if (!codes.length) return emptyMap()
  try {
    const rows = await FeePayment.aggregate([
      { $match: { InstutionId: { $in: codes } } },
      {
        $group: {
          _id: '$InstutionId',
          n: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $ne: ['$Status', false] },
                    { $ne: [{ $ifNull: ['$Deleted', false] }, true] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ])
    const map = emptyMap()
    rows.forEach((row) => {
      const code = String(row._id || '').trim()
      if (code && row.n) map.set(code, row.n)
    })
    return map
  } catch {
    return emptyMap()
  }
}

const countWhatsApp = (codes, kind) => countBy(WhatsAppLog, 'InstutionCode', codes, { Kind: kind })

const loadUsageMaps = async (codes) => {
  const [
    students,
    teachers,
    classes,
    academicYear,
    staffAccounts,
    admissions,
    inquiries,
    attendance,
    teacherAttendance,
    leave,
    timetable,
    classSchedule,
    holidays,
    announcements,
    feeStructure,
    feeCollection,
    feeConcession,
    salaryMaster,
    salaryPay,
    homework,
    assignments,
    exams,
    examMarks,
    marksheets,
    onlineExam,
    onlineQuestions,
    vehicles,
    routes,
    riders,
    hostelRooms,
    hostelAlloc,
    libraryBooks,
    libraryTx,
    storeItems,
    storeSales,
    inventory,
    slc,
    mentor,
    waNotice,
    waExamNotice,
    waExamResult,
    waFeeDemand,
    waFeeReceipt,
    waStudentAtt,
    waTeacherAtt,
    waSalary,
    waLeave,
  ] = await Promise.all([
    countBy(Student, 'InstutionCode', codes),
    countBy(Teacher, 'InstutionCode', codes),
    countBy(ClassModel, 'InstutionCode', codes),
    countBy(AcademicYear, 'InstutionCode', codes),
    countBy(User, 'InstutionCode', codes, {
      UserType: { $nin: ['Management', 'SuperAdmin', 'Student', 'Parent'] },
    }),
    countBy(Admission, 'InstutionCode', codes),
    countBy(Inquiry, 'InstutionId', codes),
    countBy(AttendanceRecord, 'InstutionId', codes),
    countBy(TeacherAttendance, 'InstutionCode', codes),
    countBy(SchoolLeave, 'InstutionCode', codes),
    countBy(Timetable, 'InstutionCode', codes),
    countBy(ClassSchedule, 'InstutionCode', codes),
    countBy(Holiday, 'InstutionId', codes),
    countBy(Announcement, 'InstutionId', codes),
    countBy(FeeStructure, 'InstutionId', codes),
    countFeeCollection(codes),
    countBy(FeeConcession, 'InstutionCode', codes),
    countBy(TeacherSalary, 'InstutionCode', codes),
    countBy(TeacherSalaryPayment, 'InstutionCode', codes),
    countBy(Homework, 'InstutionCode', codes),
    countBy(SchoolAssignment, 'InstutionCode', codes),
    countBy(ExamSchedule, 'InstutionCode', codes),
    countBy(ExamSubjectMarks, 'InstutionCode', codes),
    countBy(StudentMarksheet, 'Instution_Id', codes),
    countBy(OnlineExam, 'InstutionCode', codes),
    countBy(OnlineExamQuestion, 'InstutionCode', codes),
    countBy(Vehicle, 'InstutionCode', codes),
    countBy(TransportRoute, 'InstutionCode', codes),
    countBy(StudentTransport, 'InstutionCode', codes),
    countBy(HostelRoom, 'InstutionCode', codes),
    countBy(HostelAllocation, 'InstutionCode', codes),
    countBy(LibraryBook, 'InstutionCode', codes),
    countBy(LibraryTransaction, 'InstutionCode', codes),
    countBy(StoreItem, 'InstutionCode', codes),
    countBy(StoreSale, 'InstutionCode', codes),
    countBy(InventoryItem, 'InstutionCode', codes),
    countBy(SlcCertificate, 'InstutionCode', codes),
    countBy(StudyChat, 'InstutionCode', codes),
    countWhatsApp(codes, 'school_notice'),
    countWhatsApp(codes, 'exam_announcement'),
    countWhatsApp(codes, 'exam_result'),
    countWhatsApp(codes, 'fee_demand'),
    countWhatsApp(codes, 'fee_payment'),
    countWhatsApp(codes, 'student_attendance'),
    countWhatsApp(codes, 'teacher_attendance'),
    countWhatsApp(codes, 'salary_payment'),
    countWhatsApp(codes, 'leave_approval'),
  ])

  const timetableAll = mergeMaps(timetable, classSchedule)
  const salary = mergeMaps(salaryMaster, salaryPay)
  const online = mergeMaps(onlineExam, onlineQuestions)
  const transport = mergeMaps(vehicles, routes, riders)
  const hostel = mergeMaps(hostelRooms, hostelAlloc)
  const library = mergeMaps(libraryBooks, libraryTx)
  const store = mergeMaps(storeItems, storeSales)
  const idCards = mergeMaps(students, teachers)
  const reports = mergeMaps(students, feeCollection)

  return {
    students,
    teachers,
    classes,
    academicYear,
    staffAccounts,
    admissions,
    inquiries,
    attendance,
    teacherAttendance,
    leave,
    timetable: timetableAll,
    holidays,
    announcements,
    feeStructure,
    feeCollection,
    feeConcession,
    teacherSalary: salary,
    homework,
    assignments,
    exams,
    examMarks,
    marksheets,
    onlineExam: online,
    transport,
    hostel,
    library,
    store,
    inventory,
    idCards,
    admitCards: exams,
    slc,
    whatsappNotice: waNotice,
    whatsappExamNotice: waExamNotice,
    whatsappExamResult: waExamResult,
    whatsappFeeDemand: waFeeDemand,
    whatsappFeeReceipt: waFeeReceipt,
    whatsappStudentAttendance: waStudentAtt,
    whatsappTeacherAttendance: waTeacherAtt,
    whatsappSalary: waSalary,
    whatsappLeave: waLeave,
    mentor,
    reports,
  }
}

const buildFeatureUsage = async (codes, schools) => {
  const usage = await loadUsageMaps(codes)
  const schoolList = (schools || []).map((school) => ({
    code: String(school.code || school.Instution_Id || '').trim(),
    name: school.name || school.Instution_Name || school.code || '',
  }))

  return ERP_FEATURES.map((feature) => {
    const map = usage[feature.key] || emptyMap()
    const usedBy = []
    const unusedBy = []
    schoolList.forEach((school) => {
      const count = Number(map.get(school.code) || 0)
      if (count > 0) usedBy.push({ ...school, count })
      else unusedBy.push({ ...school, count: 0 })
    })
    return {
      ...feature,
      used: usedBy.length > 0,
      recordCount: usedBy.reduce((sum, row) => sum + row.count, 0),
      usedBy,
      unusedBy,
    }
  })
}

module.exports = { buildFeatureUsage }
