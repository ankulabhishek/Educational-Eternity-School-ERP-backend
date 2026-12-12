const examSubjectMarksModel = require('../models/examSubjectMarksModel')
const studentModel = require('../models/studentModel')
const classModel = require('../models/classModel')
const { getPermissionSet } = require('./permissionAssinment')
const mongoErrorMessages = require('./mongoErrors.json')
const { resolveAcademicYearScope } = require('../utils/academicYearScope')
const {
  isTeacherMarksUser,
  loadTeacherBatchScope,
  loadTeacherTimetableScope,
  loadClassTeacherClasses,
  teacherCanEnterTimetableMarks,
  studentsBelongToBatch,
  timetableMarksMessage,
  deniedMessage,
} = require('../utils/teacherBatchScope')

const teacherScopeFilter = (scope) => {
  const parts = []
  for (const row of scope?.classes || []) {
    const bySection = row.subjectsBySection || {}
    const whole = Array.isArray(bySection['']) ? bySection[''] : []
    if (whole.length) parts.push({ ClassCode: row.ClassCode, Subject: { $in: whole } })
    Object.entries(bySection).forEach(([section, subjects]) => {
      if (!section || !Array.isArray(subjects) || !subjects.length) return
      parts.push({ ClassCode: row.ClassCode, SectionCode: section, Subject: { $in: subjects } })
    })
  }
  return parts
}

// Get all subject marks entries (with filters)
const index = async (req, res, next) => {
  try {
    const permissionsResult = await getPermissionSet(req)
    if (!permissionsResult.studentMarksheet || !permissionsResult.studentMarksheet.split('-').includes('RA')) {
      return res.status(403).json({
        code: 403,
        success: false,
        message: 'You do not have the necessary permissions to access this resource. Please contact your administrator',
      })
    }

    const page = parseInt(req.query.PageNumber) || 1
    const limit = parseInt(req.query.PageSize) || 10
    const skip = (page - 1) * limit
    const instutionCode = req.user.InstutionCode
    const teacherScope = isTeacherMarksUser(req.user) ? await loadTeacherTimetableScope(req.user) : null
    if (teacherScope && !teacherScope.classes.length) {
      return res.status(200).json({
        success: true,
        message: 'Subject marks fetched successfully!',
        code: 200,
        totalRecords: 0,
        data: [],
      })
    }

    let searchCondition = {
      InstutionCode: instutionCode,
    }
    if (teacherScope) {
      const parts = teacherScopeFilter(teacherScope)
      if (!parts.length) {
        return res.status(200).json({
          success: true,
          message: 'Subject marks fetched successfully!',
          code: 200,
          totalRecords: 0,
          data: [],
        })
      }
      searchCondition.$or = parts
    }

    // Apply filters
    if (req.query.ClassCode) {
      searchCondition.ClassCode = req.query.ClassCode
    }
    if (req.query.SectionCode) {
      searchCondition.SectionCode = req.query.SectionCode
    }
    if (req.query.ExamType) {
      searchCondition.ExamType = { $regex: req.query.ExamType, $options: 'i' }
    }
    if (req.query.Subject) {
      searchCondition.Subject = { $regex: req.query.Subject, $options: 'i' }
    }

    // Keep marks that belong to this academic year, and marks that were saved without a date.
    const scope = await resolveAcademicYearScope(req)
    if (scope?.from && scope?.to) {
      searchCondition.$and = [
        ...(searchCondition.$and || []),
        {
          $or: [
            { ExamDate: { $gte: scope.from, $lte: scope.to } },
            { ExamDate: null },
            { ExamDate: { $exists: false } },
          ],
        },
      ]
    }

    const [subjectMarks, totalCount] = await Promise.all([
      examSubjectMarksModel.find(searchCondition).skip(skip).limit(limit).sort({ createdAt: -1 }),
      examSubjectMarksModel.countDocuments(searchCondition),
    ])

    res.status(200).json({
      success: true,
      message: 'Subject marks fetched successfully!',
      code: 200,
      totalRecords: totalCount,
      data: subjectMarks,
    })
  } catch (error) {
    console.error('Error fetching subject marks:', error)
    const matchedKey = Object.keys(mongoErrorMessages).find((key) => error.message.includes(key))
    const errorMessage = matchedKey ? mongoErrorMessages[matchedKey] : error.message
    res.status(500).json({
      success: false,
      message: errorMessage || 'Failed to fetch subject marks',
      code: 500,
      error: errorMessage,
    })
  }
}

// Get subject marks for a specific class/section/exam/subject
const show = async (req, res, next) => {
  try {
    const permissionsResult = await getPermissionSet(req)
    if (!permissionsResult.studentMarksheet || !permissionsResult.studentMarksheet.split('-').includes('RA')) {
      return res.status(403).json({
        code: 403,
        success: false,
        message: 'You do not have the necessary permissions to access this resource. Please contact your administrator',
      })
    }

    const { ClassCode, SectionCode, ExamType, Subject } = req.query
    const instutionCode = req.user.InstutionCode

    if (!ClassCode || !ExamType || !Subject) {
      return res.status(400).json({
        success: false,
        code: 400,
        message: 'ClassCode, ExamType, and Subject are required',
      })
    }
    if (isTeacherMarksUser(req.user)) {
      const teacherScope = await loadTeacherTimetableScope(req.user)
      if (!teacherScope.classes.length || !teacherCanEnterTimetableMarks(teacherScope, { classCode: ClassCode, sectionCode: SectionCode, subject: Subject })) {
        return res.status(403).json({ success: false, code: 403, message: timetableMarksMessage })
      }
    }

    const searchCondition = {
      InstutionCode: instutionCode,
      ClassCode,
      ExamType,
      Subject,
    }

    const scope = await resolveAcademicYearScope(req)
    if (scope?.from && scope?.to) {
      searchCondition.$and = [
        {
          $or: [
            { ExamDate: { $gte: scope.from, $lte: scope.to } },
            { ExamDate: null },
            { ExamDate: { $exists: false } },
          ],
        },
      ]
    }

    if (SectionCode) {
      searchCondition.SectionCode = SectionCode
    } else {
      searchCondition.SectionCode = { $in: ['', null] }
    }

    const subjectMarks = await examSubjectMarksModel.findOne(searchCondition)

    if (!subjectMarks) {
      return res.status(200).json({
        success: true,
        message: 'No marks found for this subject',
        code: 200,
        data: null,
      })
    }

    res.status(200).json({
      success: true,
      message: 'Subject marks fetched successfully!',
      code: 200,
      data: subjectMarks,
    })
  } catch (error) {
    console.error('Error fetching subject marks:', error)
    const matchedKey = Object.keys(mongoErrorMessages).find((key) => error.message.includes(key))
    const errorMessage = matchedKey ? mongoErrorMessages[matchedKey] : error.message
    res.status(500).json({
      success: false,
      message: errorMessage || 'Failed to fetch subject marks',
      code: 500,
      error: errorMessage,
    })
  }
}

// Create or update subject marks (upsert)
const store = async (req, res, next) => {
  try {
    const permissionsResult = await getPermissionSet(req)
    if (!permissionsResult.studentMarksheet || !permissionsResult.studentMarksheet.split('-').includes('W')) {
      return res.status(403).json({
        code: 403,
        success: false,
        message: 'You do not have the necessary permissions to access this resource. Please contact your administrator',
      })
    }

    const {
      ClassCode,
      SectionCode = '',
      ExamType,
      Subject,
      ExamDate,
      MaxMarks,
      Marks, // Array of { Student_Id, Student_Name, Obtained, Status }
    } = req.body

    const instutionCode = req.user.InstutionCode

    // Validation
    if (!ClassCode || !ExamType || !Subject || !MaxMarks || !Marks || !Array.isArray(Marks)) {
      return res.status(400).json({
        success: false,
        code: 400,
        message: 'ClassCode, ExamType, Subject, MaxMarks, and Marks array are required',
      })
    }

    const teacherScope = isTeacherMarksUser(req.user) ? await loadTeacherTimetableScope(req.user) : null
    if (isTeacherMarksUser(req.user)) {
      if (!teacherScope?.classes?.length) {
        return res.status(403).json({ success: false, code: 403, message: timetableMarksMessage })
      }
      if (!teacherCanEnterTimetableMarks(teacherScope, { classCode: ClassCode, sectionCode: SectionCode, subject: Subject })) {
        return res.status(403).json({ success: false, code: 403, message: timetableMarksMessage })
      }
    }

    // Get class name
    const classInfo = await classModel.findOne({
      ClassCode,
      InstutionCode: instutionCode,
    }).select('ClassName').lean()

    if (!classInfo) {
      return res.status(404).json({
        success: false,
        code: 404,
        message: 'Class not found',
      })
    }

    // Get section name if SectionCode provided
    let sectionName = ''
    if (SectionCode) {
      const sectionModel = require('../models/sectionModel')
      const sectionInfo = await sectionModel.findOne({
        SectionCode,
        ClassCode,
        InstutionCode: instutionCode,
      }).select('SectionName').lean()
      sectionName = sectionInfo?.SectionName || ''
    }

    // Validate marks
    for (const mark of Marks) {
      if (!mark.Student_Id || mark.Obtained === undefined || mark.Obtained === null) {
        return res.status(400).json({
          success: false,
          code: 400,
          message: 'Each mark entry must have Student_Id and Obtained marks',
        })
      }
      if (mark.Obtained > MaxMarks) {
        return res.status(400).json({
          success: false,
          code: 400,
          message: `Obtained marks (${mark.Obtained}) cannot exceed MaxMarks (${MaxMarks}) for student ${mark.Student_Id}`,
        })
      }
    }

    if (teacherScope) {
      const check = await studentsBelongToBatch(req.user, {
        classCode: ClassCode,
        className: classInfo.ClassName,
        sectionCode: SectionCode,
        sectionName,
        studentIds: Marks.map((mark) => mark.Student_Id),
      })
      if (!check.ok) {
        return res.status(403).json({ success: false, code: 403, message: deniedMessage })
      }
    }

    // Upsert: find existing or create new
    const searchCondition = {
      InstutionCode: instutionCode,
      ClassCode,
      SectionCode: SectionCode || '',
      ExamType,
      Subject,
    }

    const existingMarks = await examSubjectMarksModel.findOne(searchCondition)
    let savedMarks = Marks
    if (teacherScope && existingMarks && Array.isArray(existingMarks.Marks)) {
      const incomingIds = new Set(Marks.map((mark) => String(mark.Student_Id || '').trim()))
      const kept = existingMarks.Marks.filter((mark) => !incomingIds.has(String(mark.Student_Id || '').trim()))
      savedMarks = [...kept, ...Marks]
    }

    const marksData = {
      InstutionCode: instutionCode,
      ClassCode,
      ClassName: classInfo.ClassName,
      SectionCode: SectionCode || '',
      SectionName: sectionName,
      ExamType,
      Subject,
      ExamDate: ExamDate ? new Date(ExamDate) : undefined,
      MaxMarks,
      Marks: savedMarks,
      CreatedBy: req.user.MemberId || req.user._id?.toString() || '',
      CreatedByName: req.user.Name || req.user.UserName || '',
    }

    let result
    if (existingMarks) {
      // Update existing
      result = await examSubjectMarksModel.findOneAndUpdate(
        searchCondition,
        { $set: marksData },
        { new: true, runValidators: true }
      )
    } else {
      // Create new
      result = await examSubjectMarksModel.create(marksData)
    }

    res.status(existingMarks ? 200 : 201).json({
      success: true,
      message: existingMarks ? 'Subject marks updated successfully!' : 'Subject marks created successfully!',
      code: existingMarks ? 200 : 201,
      data: result,
    })
  } catch (error) {
    console.error('Error saving subject marks:', error)
    const matchedKey = Object.keys(mongoErrorMessages).find((key) => error.message.includes(key))
    const errorMessage = matchedKey ? mongoErrorMessages[matchedKey] : error.message
    res.status(500).json({
      success: false,
      message: errorMessage || 'Failed to save subject marks',
      code: 500,
      error: errorMessage,
    })
  }
}

// Delete subject marks
const destroy = async (req, res, next) => {
  try {
    const permissionsResult = await getPermissionSet(req)
    if (!permissionsResult.studentMarksheet || !permissionsResult.studentMarksheet.split('-').includes('D')) {
      return res.status(403).json({
        code: 403,
        success: false,
        message: 'You do not have the necessary permissions to access this resource. Please contact your administrator',
      })
    }

    const { id } = req.body
    const instutionCode = req.user.InstutionCode

    if (!id) {
      return res.status(400).json({
        success: false,
        code: 400,
        message: 'Subject marks ID is required',
      })
    }

    const existing = await examSubjectMarksModel.findOne({
      _id: id,
      InstutionCode: instutionCode,
    }).lean()
    if (!existing) {
      return res.status(404).json({
        success: false,
        code: 404,
        message: 'Subject marks not found',
      })
    }
    if (isTeacherMarksUser(req.user)) {
      const teacherScope = await loadTeacherTimetableScope(req.user)
      if (
        !teacherCanEnterTimetableMarks(teacherScope, {
          classCode: existing.ClassCode,
          sectionCode: existing.SectionCode,
          subject: existing.Subject,
        })
      ) {
        return res.status(403).json({ success: false, code: 403, message: timetableMarksMessage })
      }
    }

    const deleted = await examSubjectMarksModel.findOneAndDelete({
      _id: id,
      InstutionCode: instutionCode,
    })

    if (!deleted) {
      return res.status(404).json({
        success: false,
        code: 404,
        message: 'Subject marks not found',
      })
    }

    res.status(200).json({
      success: true,
      message: 'Subject marks deleted successfully!',
      code: 200,
    })
  } catch (error) {
    console.error('Error deleting subject marks:', error)
    const matchedKey = Object.keys(mongoErrorMessages).find((key) => error.message.includes(key))
    const errorMessage = matchedKey ? mongoErrorMessages[matchedKey] : error.message
    res.status(500).json({
      success: false,
      message: errorMessage || 'Failed to delete subject marks',
      code: 500,
      error: errorMessage,
    })
  }
}

const myBatch = async (req, res) => {
  try {
    const permissionsResult = await getPermissionSet(req)
    if (!permissionsResult.studentMarksheet || !permissionsResult.studentMarksheet.split('-').includes('RA')) {
      return res.status(403).json({
        code: 403,
        success: false,
        message: 'You do not have the necessary permissions to access this resource. Please contact your administrator',
      })
    }
    if (!isTeacherMarksUser(req.user)) {
      return res.status(200).json({
        success: true,
        message: 'Marks entry is not limited to a teacher batch for this account',
        code: 200,
        data: { classes: [], limited: false },
      })
    }
    const scope = await loadTeacherBatchScope(req.user)
    return res.status(200).json({
      success: true,
      message: scope.classes.length ? 'Assigned class and section loaded' : 'No class or section is assigned to this teacher',
      code: 200,
      data: { classes: scope.classes, limited: true },
    })
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to load assigned class',
      code: 500,
    })
  }
}

const myTimetable = async (req, res) => {
  try {
    if (!isTeacherMarksUser(req.user)) {
      return res.status(200).json({
        success: true,
        code: 200,
        data: { classes: [], limited: false },
      })
    }
    const scope = await loadTeacherTimetableScope(req.user)
    return res.status(200).json({
      success: true,
      message: scope.classes.length
        ? 'Timetable classes loaded'
        : 'No class on your timetable is assigned to you',
      code: 200,
      data: { classes: scope.classes, limited: true },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not load timetable classes', code: 500 })
  }
}

const myClassTeacher = async (req, res) => {
  try {
    if (!isTeacherMarksUser(req.user)) {
      return res.status(200).json({ success: true, code: 200, data: { classes: [], limited: false } })
    }
    const classes = await loadClassTeacherClasses(req.user)
    return res.status(200).json({
      success: true,
      message: classes.length ? 'Class teacher classes loaded' : 'You are not a class teacher',
      code: 200,
      data: { classes, limited: true },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not load class teacher classes', code: 500 })
  }
}

module.exports = {
  index,
  show,
  store,
  destroy,
  myBatch,
  myTimetable,
  myClassTeacher,
}

