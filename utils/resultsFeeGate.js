const studentModel = require('../models/studentModel')
const { SystemSettings } = require('../models/academicYearModel')
const { refreshStudentOutstanding } = require('./refreshStudentOutstanding')

const flagOn = (value) => value === true || value === 'true' || value === 1 || value === '1'

const isStudentUser = (user) => String(user?.UserType || '').trim() === 'Student'

const parseOutstanding = (value) => {
  const n = Number(String(value ?? '0').replace(/,/g, '').trim())
  return Number.isFinite(n) ? n : 0
}

/**
 * School policy: when BlockResultsIfFeePending is on, students with outstanding fee
 * cannot view marks / marksheets. Staff and admin are never blocked.
 */
const isBlockResultsIfFeePendingEnabled = async (instutionCode) => {
  const school = String(instutionCode || '').trim()
  if (!school) return false
  const settings = await SystemSettings.findOne({ InstutionCode: school })
    .select('BlockResultsIfFeePending Settings')
    .lean()
  if (!settings) return false
  return (
    flagOn(settings.BlockResultsIfFeePending) ||
    flagOn(settings.Settings?.BlockResultsIfFeePending)
  )
}

/**
 * @returns {Promise<null|{ status:number, code:string, message:string, outstanding?:number }>}
 */
const assertStudentCanViewResults = async (req, registrationNumber) => {
  if (!isStudentUser(req.user)) return null

  const school = String(req.user?.InstutionCode || '').trim()
  const reg = String(registrationNumber || '').trim()
  if (!school || !reg) {
    return {
      status: 400,
      code: 'REGISTRATION_REQUIRED',
      message: 'Student registration number is required',
    }
  }

  const enabled = await isBlockResultsIfFeePendingEnabled(school)
  if (!enabled) return null

  let student = await studentModel.findOne({
    InstutionCode: school,
    Registration_Number: reg,
  })
  if (!student) {
    return {
      status: 404,
      code: 'STUDENT_NOT_FOUND',
      message: 'Student record was not found',
    }
  }

  try {
    await refreshStudentOutstanding(school, student)
    student = await studentModel.findById(student._id).select('OutstandingAmount').lean() || student
  } catch (_) {
    // Fall back to stored OutstandingAmount if live refresh fails.
  }

  const outstanding = parseOutstanding(student.OutstandingAmount)
  if (outstanding > 0.009) {
    return {
      status: 403,
      code: 'RESULTS_BLOCKED_FEE_PENDING',
      message:
        'Your exam results are hidden because school fees are pending. Please clear dues to view marks and report cards.',
      outstanding,
    }
  }
  return null
}

module.exports = {
  isStudentUser,
  isBlockResultsIfFeePendingEnabled,
  assertStudentCanViewResults,
}
