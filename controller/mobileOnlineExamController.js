/**
 * Mobile-only online exam helpers.
 * Reuses shared online-exam models/logic without changing web route behaviour
 * beyond additive prepare-paper options already on the shared controller.
 */
const { SystemSettings } = require('../models/academicYearModel')
const { OnlineExam, OnlineExamQuestion } = require('../models/onlineExamModel')
const onlineExam = require('./onlineExamController')
const { renderOnlineExamPaperPdf } = require('../utils/onlineExamPaperPdf')
const { errorResponse } = require('../utils/response')

const schoolOf = (req) => String(req.user?.InstutionCode || '').trim()

const schoolNameOf = async (req) => {
  const code = schoolOf(req)
  if (!code) return 'School'
  const settings = await SystemSettings.findOne({ InstutionCode: code }).select('School_Name').lean()
  return String(settings?.School_Name || req.user?.InstutionName || 'School').trim() || 'School'
}

/** Same as /online-exam/prepare-paper (mobile alias). */
const preparePaper = (req, res) => onlineExam.preparePaper(req, res)

/**
 * Build + download a printable question paper / answer key PDF for mobile.
 * Body: examId, reshuffle?, shuffle?, includeAnswers?, questionIds?
 */
const paperPdf = async (req, res) => {
  try {
    const school = schoolOf(req)
    if (!school) return errorResponse(res, 'Institution context not found', 401)
    if (String(req.user?.UserType || '').trim().toLowerCase() === 'student') {
      return errorResponse(res, 'Only staff can print exam papers', 403)
    }

    const examId = String(req.body.examId || req.query.examId || '').trim()
    if (!examId) return errorResponse(res, 'Exam is required', 400)

    // Reuse preparePaper by capturing JSON, then render PDF.
    let payload = null
    const fakeRes = {
      statusCode: 200,
      status(code) {
        this.statusCode = code
        return this
      },
      json(body) {
        payload = body
        return this
      },
    }
    await onlineExam.preparePaper(req, fakeRes)
    if (!payload?.success || !payload?.data) {
      return res.status(fakeRes.statusCode || 400).json(
        payload || { success: false, message: 'Could not prepare the question paper' }
      )
    }

    const answerKey = req.body.includeAnswers === true || req.body.includeAnswers === 'true' || req.query.answerKey === '1'
    const schoolName = await schoolNameOf(req)
    const bytes = await renderOnlineExamPaperPdf({
      schoolName,
      exam: payload.data.exam || {},
      questions: payload.data.questions || [],
      totalMarks: payload.data.totalMarks || 0,
      answerKey,
    })

    const safeTitle = String(payload.data.exam?.Title || 'exam').replace(/[^\w.-]+/g, '_')
    const fileName = `${safeTitle}${answerKey ? '_answer_key' : '_question_paper'}.pdf`
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`)
    return res.status(200).send(bytes)
  } catch (error) {
    return errorResponse(res, error.message || 'Could not generate the exam PDF', 500)
  }
}

/** Question pool stats for an exam (helps mobile paper builder). */
const poolStats = async (req, res) => {
  try {
    if (String(req.user?.UserType || '').trim().toLowerCase() === 'student') {
      return errorResponse(res, 'Only staff can view the question pool', 403)
    }
    const examId = String(req.query.examId || '').trim()
    if (!examId) return errorResponse(res, 'Exam is required', 400)
    const exam = await OnlineExam.findOne({ _id: examId, InstutionCode: schoolOf(req) }).lean()
    if (!exam) return errorResponse(res, 'Exam not found', 404)

    const classes = [exam.Class, exam.ClassCode].map((v) => String(v || '').trim()).filter(Boolean)
    const query = {
      InstutionCode: schoolOf(req),
      Status: true,
      Subject: new RegExp(`^${String(exam.Subject || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      $or: [{ Class: { $in: classes } }, { ClassCode: { $in: classes } }],
      ...(exam.QuestionType === 'mixed' ? {} : { Type: exam.QuestionType }),
    }
    const rows = await OnlineExamQuestion.find(query).sort({ createdAt: -1 }).lean()
    const mcq = rows.filter((q) => q.Type === 'mcq').length
    const long = rows.filter((q) => q.Type === 'long').length
    return res.status(200).json({
      success: true,
      code: 200,
      message: 'Pool retrieved',
      data: {
        examId: exam._id,
        needed: exam.QuestionCount,
        total: rows.length,
        mcq,
        long,
        ready: rows.length >= exam.QuestionCount,
        questions: rows.map((q) => ({
          _id: q._id,
          QuestionText: q.QuestionText,
          Type: q.Type,
          Marks: q.Marks,
          CorrectOption: q.CorrectOption,
          Options: q.Options || [],
        })),
      },
    })
  } catch (error) {
    return errorResponse(res, error.message || 'Could not load question pool', 500)
  }
}

module.exports = {
  preparePaper,
  paperPdf,
  poolStats,
  // Passthroughs so mobile can use one prefix
  getQuestions: onlineExam.getQuestions,
  createQuestion: onlineExam.createQuestion,
  updateQuestion: onlineExam.updateQuestion,
  deleteQuestion: onlineExam.deleteQuestion,
  getExams: onlineExam.getExams,
  createExam: onlineExam.createExam,
  updateExam: onlineExam.updateExam,
  deleteExam: onlineExam.deleteExam,
  createPaper: onlineExam.createPaper,
  getPaper: onlineExam.getPaper,
  schedulePaper: onlineExam.schedulePaper,
  getAttempts: onlineExam.getAttempts,
  getAttemptDetail: onlineExam.getAttemptDetail,
  gradeAttempt: onlineExam.gradeAttempt,
}
