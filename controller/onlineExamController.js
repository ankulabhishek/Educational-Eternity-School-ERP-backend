const mongoose = require('mongoose')
const studentModel = require('../models/studentModel')
const { OnlineExamQuestion, OnlineExam, OnlineExamAttempt } = require('../models/onlineExamModel')
const { pickQuestions, publicQuestion, scoreAnswers } = require('../utils/onlineExamPaper')
const { resolveOwnStudentRegistration } = require('../utils/studentPortalAccess')
const { successResponse, errorResponse } = require('../utils/response')

const OPTION_KEYS = ['A', 'B', 'C', 'D', 'E', 'F']

const isStudent = (req) => String(req.user?.UserType || '').trim().toLowerCase() === 'student'

const schoolOf = (req) => String(req.user?.InstutionCode || '').trim()

const escapeRegex = (value) => String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const requireStaff = (req, res) => {
  if (!schoolOf(req)) {
    errorResponse(res, 'Institution context not found', 401)
    return false
  }
  if (isStudent(req)) {
    errorResponse(res, 'Students cannot manage exams', 403)
    return false
  }
  return true
}

const normalizeOptions = (options) =>
  (Array.isArray(options) ? options : [])
    .map((option, index) => ({
      Key: String(option?.Key || OPTION_KEYS[index] || '').trim().toUpperCase(),
      Text: String(option?.Text || '').trim(),
    }))
    .filter((option) => option.Key && option.Text)
    .slice(0, 6)

const questionPayload = (body, existing = {}) => {
  const type = String(body.Type || existing.Type || '').trim().toLowerCase()
  const options = type === 'mcq' ? normalizeOptions(body.Options ?? existing.Options) : []
  const correct = type === 'mcq'
    ? String(body.CorrectOption ?? existing.CorrectOption ?? '').trim().toUpperCase()
    : ''
  return {
    Class: String(body.Class ?? existing.Class ?? '').trim(),
    ClassCode: String(body.ClassCode ?? existing.ClassCode ?? '').trim(),
    Subject: String(body.Subject ?? existing.Subject ?? '').trim(),
    QuestionText: String(body.QuestionText ?? existing.QuestionText ?? '').trim(),
    Type: type,
    Options: options,
    CorrectOption: correct,
    // Bank questions do not carry marks — marks are set when building a paper.
    Marks: Math.max(0, Number(body.Marks ?? existing.Marks) || 0),
  }
}

const validateQuestion = (payload) => {
  if (!payload.Class || !payload.Subject || !payload.QuestionText) {
    return 'Class, subject, and question text are required'
  }
  if (!['mcq', 'long'].includes(payload.Type)) return 'Question type must be MCQ or long answer'
  if (payload.Type === 'mcq') {
    if (payload.Options.length < 4) return 'An MCQ needs four options (A–D)'
    if (!payload.Options.some((option) => option.Key === payload.CorrectOption)) {
      return 'Choose the correct option'
    }
  }
  return ''
}

const normalizePaperItems = (items) =>
  (Array.isArray(items) ? items : [])
    .map((item) => ({
      Question_Id: String(item?.Question_Id || item?.questionId || item?._id || '').trim(),
      Marks: Math.max(1, Number(item?.Marks ?? item?.marks) || 1),
    }))
    .filter((item) => item.Question_Id && mongoose.Types.ObjectId.isValid(item.Question_Id))

const applyPaperMarks = (questions, paperItems = []) => {
  const marksById = new Map(
    (Array.isArray(paperItems) ? paperItems : []).map((item) => [
      String(item.Question_Id),
      Math.max(1, Number(item.Marks) || 1),
    ])
  )
  return (Array.isArray(questions) ? questions : []).map((question) => {
    const plain = typeof question.toObject === 'function' ? question.toObject() : { ...question }
    const override = marksById.get(String(plain._id))
    if (override != null) plain.Marks = override
    return plain
  })
}

const paperView = (exam, questions = []) => {
  const items = Array.isArray(exam.PaperItems) ? exam.PaperItems : []
  const marked = applyPaperMarks(questions, items)
  const totalMarks = marked.reduce((sum, q) => sum + (Number(q.Marks) || 0), 0)
  return {
    exam: {
      _id: exam._id,
      Title: exam.Title,
      ExamName: exam.ExamName || exam.Title,
      ExamType: exam.ExamType || '',
      Class: exam.Class,
      ClassCode: exam.ClassCode,
      Subject: exam.Subject,
      DurationMinutes: exam.DurationMinutes,
      Instructions: exam.Instructions,
      Mode: exam.Mode,
      Status: exam.Status,
      StartsAt: exam.StartsAt,
      EndsAt: exam.EndsAt,
      QuestionCount: marked.length,
      PaperItems: items,
    },
    questions: marked.map((question) => ({
      ...publicQuestion(question),
      CorrectOption: question.CorrectOption || '',
      Marks: Number(question.Marks) || 0,
    })),
    totalMarks,
  }
}

const classMatch = (exam, student) => {
  const studentValues = [student?.Class, student?.Class_Code]
    .map((value) => String(value || '').trim().toLowerCase())
    .filter(Boolean)
  const examValues = [exam?.Class, exam?.ClassCode]
    .map((value) => String(value || '').trim().toLowerCase())
    .filter(Boolean)
  return examValues.some((value) => studentValues.includes(value))
}

const sectionMatch = (exam, student) => {
  const examSection = String(exam?.Section || '').trim().toLowerCase()
  if (!examSection) return true
  const studentSections = [student?.Section, student?.SectionCode]
    .map((value) => String(value || '').trim().toLowerCase())
    .filter(Boolean)
  return studentSections.includes(examSection)
}

const poolQuery = (exam) => {
  const classes = [exam.Class, exam.ClassCode].map((value) => String(value || '').trim()).filter(Boolean)
  return {
    InstutionCode: exam.InstutionCode,
    Status: true,
    Subject: new RegExp(`^${escapeRegex(exam.Subject)}$`, 'i'),
    $or: [
      { Class: { $in: classes } },
      { ClassCode: { $in: classes } },
    ],
    ...(exam.QuestionType === 'mixed' ? {} : { Type: exam.QuestionType }),
  }
}

const loadQuestionsByIds = (ids) =>
  OnlineExamQuestion.find({ _id: { $in: ids } }).then((rows) => {
    const byId = new Map(rows.map((row) => [String(row._id), row]))
    return ids.map((id) => byId.get(String(id))).filter(Boolean)
  })

const mergeStudentAnswers = (existing, incoming, questionIds) => {
  const allowed = new Set(questionIds.map((id) => String(id)))
  const previous = new Map((existing || []).map((answer) => [String(answer.Question_Id), answer]))
  ;(Array.isArray(incoming) ? incoming : []).forEach((answer) => {
    const id = String(answer?.Question_Id || '')
    if (!allowed.has(id)) return
    const prior = previous.get(id)
    previous.set(id, {
      Question_Id: answer.Question_Id,
      SelectedOption: String(answer.SelectedOption || '').trim().toUpperCase().slice(0, 2),
      LongAnswer: String(answer.LongAnswer || '').slice(0, 8000),
      AwardedMarks: Number(prior?.AwardedMarks) || 0,
    })
  })
  return [...previous.values()]
}

const finishAttempt = async (attempt, questions, answers) => {
  const scored = scoreAnswers(questions, answers)
  attempt.Answers = answers
  attempt.McqScore = scored.mcqScore
  attempt.LongScore = scored.longScore
  attempt.TotalScore = scored.totalScore
  attempt.MaxScore = scored.maxScore
  attempt.Status = attempt.Status === 'InProgress'
    ? (new Date(attempt.EndsAt).getTime() <= Date.now() ? 'AutoSubmitted' : 'Submitted')
    : attempt.Status
  if (!attempt.SubmittedAt) attempt.SubmittedAt = new Date()
  await attempt.save()
  return scored
}

const attemptView = (attempt, questions, { includeAnswers = false } = {}) => ({
  attemptId: attempt._id,
  status: attempt.Status,
  startedAt: attempt.StartedAt,
  endsAt: attempt.EndsAt,
  submittedAt: attempt.SubmittedAt,
  serverNow: new Date().toISOString(),
  answers: (attempt.Answers || []).map((answer) => ({
    Question_Id: answer.Question_Id,
    SelectedOption: answer.SelectedOption,
    LongAnswer: answer.LongAnswer,
    ...(includeAnswers ? { AwardedMarks: answer.AwardedMarks } : {}),
  })),
  questions: questions.map((question) => (
    includeAnswers
      ? {
          ...publicQuestion(question),
          CorrectOption: question.CorrectOption || '',
        }
      : publicQuestion(question)
  )),
  mcqScore: attempt.McqScore,
  longScore: attempt.LongScore,
  totalScore: attempt.TotalScore,
  maxScore: attempt.MaxScore,
})

const getQuestions = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const rows = await OnlineExamQuestion.find({ InstutionCode: schoolOf(req), Status: true })
      .sort({ createdAt: -1 })
      .lean()
    return successResponse(res, rows, 'Questions retrieved successfully')
  } catch (error) {
    return errorResponse(res, 'Failed to fetch questions', 500)
  }
}

const createQuestion = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const payload = questionPayload(req.body)
    const problem = validateQuestion(payload)
    if (problem) return errorResponse(res, problem, 400)
    const question = await OnlineExamQuestion.create({
      ...payload,
      InstutionCode: schoolOf(req),
    })
    return successResponse(res, question, 'Question added', 201)
  } catch (error) {
    return errorResponse(res, 'Failed to add question', 500)
  }
}

const updateQuestion = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const question = await OnlineExamQuestion.findOne({
      _id: req.body.questionId,
      InstutionCode: schoolOf(req),
    })
    if (!question) return errorResponse(res, 'Question not found', 404)
    const payload = questionPayload(req.body, question)
    const problem = validateQuestion(payload)
    if (problem) return errorResponse(res, problem, 400)
    Object.assign(question, payload)
    await question.save()
    return successResponse(res, question, 'Question updated')
  } catch (error) {
    return errorResponse(res, 'Failed to update question', 500)
  }
}

const deleteQuestion = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const questionId = req.body.questionId || req.query.questionId
    const question = await OnlineExamQuestion.findOneAndUpdate(
      { _id: questionId, InstutionCode: schoolOf(req) },
      { Status: false },
      { new: true }
    )
    if (!question) return errorResponse(res, 'Question not found', 404)
    return successResponse(res, null, 'Question removed')
  } catch (error) {
    return errorResponse(res, 'Failed to remove question', 500)
  }
}

const examPayload = (body, existing = {}) => {
  const examName = String(body.ExamName ?? existing.ExamName ?? '').trim()
  const examType = String(body.ExamType ?? existing.ExamType ?? '').trim()
  const subject = String(body.Subject ?? existing.Subject ?? '').trim()
  const title = String(body.Title ?? existing.Title ?? '').trim()
    || [examName || examType, subject].filter(Boolean).join(' · ')
  return {
    Title: title,
    ExamName: examName || title,
    ExamType: examType,
    Class: String(body.Class ?? existing.Class ?? '').trim(),
    ClassCode: String(body.ClassCode ?? existing.ClassCode ?? '').trim(),
    Section: String(body.Section ?? existing.Section ?? '').trim(),
    Subject: subject,
    QuestionType: ['mcq', 'long', 'mixed'].includes(body.QuestionType) ? body.QuestionType : (existing.QuestionType || 'mixed'),
    DurationMinutes: Math.max(1, Number(body.DurationMinutes ?? existing.DurationMinutes) || 30),
    QuestionCount: Math.max(1, Number(body.QuestionCount ?? existing.QuestionCount) || 1),
    ShuffleQuestions: body.ShuffleQuestions === undefined
      ? existing.ShuffleQuestions !== false
      : body.ShuffleQuestions === true || body.ShuffleQuestions === 'true' || body.ShuffleQuestions === 1 || body.ShuffleQuestions === '1',
    Instructions: String(body.Instructions ?? existing.Instructions ?? '').trim(),
    Mode: ['online', 'offline', 'both'].includes(body.Mode) ? body.Mode : (existing.Mode || 'both'),
    Status: ['Draft', 'Published', 'Closed'].includes(body.Status) ? body.Status : (existing.Status || 'Draft'),
    StartsAt: body.StartsAt ? new Date(body.StartsAt) : (body.StartsAt === null ? null : existing.StartsAt || null),
    EndsAt: body.EndsAt ? new Date(body.EndsAt) : (body.EndsAt === null ? null : existing.EndsAt || null),
  }
}

/** Create a curated question paper (offline print and/or later online schedule). */
const createPaper = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const items = normalizePaperItems(req.body.items || req.body.PaperItems)
    if (!items.length) return errorResponse(res, 'Select at least one question for the paper', 400)

    const ids = items.map((item) => new mongoose.Types.ObjectId(item.Question_Id))
    const questions = await OnlineExamQuestion.find({
      _id: { $in: ids },
      InstutionCode: schoolOf(req),
      Status: true,
    })
    if (questions.length !== items.length) {
      return errorResponse(res, 'One or more selected questions were not found', 400)
    }

    const payload = examPayload({
      ...req.body,
      Mode: req.body.Mode || 'offline',
      Status: req.body.Status || 'Draft',
      QuestionCount: items.length,
      ShuffleQuestions: false,
      Section: '',
    })
    if (!payload.Class || !payload.Subject || !(payload.ExamName || payload.Title)) {
      return errorResponse(res, 'Exam type, class, and subject are required', 400)
    }

    const paperItems = items.map((item) => ({
      Question_Id: new mongoose.Types.ObjectId(item.Question_Id),
      Marks: item.Marks,
    }))

    const exam = await OnlineExam.create({
      ...payload,
      InstutionCode: schoolOf(req),
      PaperItems: paperItems,
      OfflineQuestionIds: paperItems.map((item) => item.Question_Id),
      QuestionCount: paperItems.length,
    })

    const ordered = await loadQuestionsByIds(paperItems.map((item) => item.Question_Id))
    return successResponse(res, paperView(exam, ordered), 'Question paper created', 201)
  } catch (error) {
    return errorResponse(res, 'Failed to create the question paper', 500)
  }
}

const getPaper = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const examId = String(req.query.examId || req.query.paperId || '').trim()
    if (!examId) return errorResponse(res, 'Paper is required', 400)
    const exam = await OnlineExam.findOne({ _id: examId, InstutionCode: schoolOf(req) })
    if (!exam) return errorResponse(res, 'Question paper not found', 404)
    const ids = (exam.PaperItems || []).map((item) => item.Question_Id)
    const questions = ids.length
      ? await loadQuestionsByIds(ids)
      : await loadQuestionsByIds(exam.OfflineQuestionIds || [])
    return successResponse(res, paperView(exam, questions), 'Question paper retrieved')
  } catch (error) {
    return errorResponse(res, 'Failed to load the question paper', 500)
  }
}

/** Schedule a curated paper for the student portal (online). */
const schedulePaper = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const exam = await OnlineExam.findOne({ _id: req.body.examId || req.body.paperId, InstutionCode: schoolOf(req) })
    if (!exam) return errorResponse(res, 'Question paper not found', 404)
    if (!(exam.PaperItems || []).length && !(exam.OfflineQuestionIds || []).length) {
      return errorResponse(res, 'This paper has no questions to schedule', 400)
    }
    const startsAt = req.body.StartsAt ? new Date(req.body.StartsAt) : null
    const endsAt = req.body.EndsAt ? new Date(req.body.EndsAt) : null
    if (!startsAt || Number.isNaN(startsAt.getTime())) {
      return errorResponse(res, 'Start date and time are required', 400)
    }
    if (!endsAt || Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= startsAt.getTime()) {
      return errorResponse(res, 'End date and time must be after the start', 400)
    }
    if (req.body.DurationMinutes != null) {
      exam.DurationMinutes = Math.max(1, Number(req.body.DurationMinutes) || exam.DurationMinutes || 30)
    }
    exam.StartsAt = startsAt
    exam.EndsAt = endsAt
    // Offline papers become available online too once scheduled.
    exam.Mode = exam.Mode === 'offline' ? 'both' : (['online', 'both'].includes(exam.Mode) ? exam.Mode : 'online')
    exam.Status = 'Published'
    exam.ShuffleQuestions = false
    await exam.save()
    const questions = await loadQuestionsByIds((exam.PaperItems || []).map((i) => i.Question_Id))
    return successResponse(res, paperView(exam, questions), 'Exam scheduled for students')
  } catch (error) {
    return errorResponse(res, 'Failed to schedule the exam', 500)
  }
}

const getExams = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const exams = await OnlineExam.find({ InstutionCode: schoolOf(req) }).sort({ createdAt: -1 }).lean()
    return successResponse(res, exams, 'Exams retrieved successfully')
  } catch (error) {
    return errorResponse(res, 'Failed to fetch exams', 500)
  }
}

const createExam = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const payload = examPayload(req.body)
    if (!payload.Title || !payload.Class || !payload.Subject) {
      return errorResponse(res, 'Title, class, and subject are required', 400)
    }
    const exam = await OnlineExam.create({ ...payload, InstutionCode: schoolOf(req) })
    return successResponse(res, exam, 'Exam created', 201)
  } catch (error) {
    return errorResponse(res, 'Failed to create exam', 500)
  }
}

const updateExam = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const exam = await OnlineExam.findOne({ _id: req.body.examId, InstutionCode: schoolOf(req) })
    if (!exam) return errorResponse(res, 'Exam not found', 404)
    const payload = examPayload(req.body, exam)
    if (!payload.Title || !payload.Class || !payload.Subject) {
      return errorResponse(res, 'Title, class, and subject are required', 400)
    }
    const poolChanged = payload.Class !== exam.Class
      || payload.Subject !== exam.Subject
      || payload.QuestionType !== exam.QuestionType
      || payload.QuestionCount !== exam.QuestionCount
      || payload.ShuffleQuestions !== exam.ShuffleQuestions
    Object.assign(exam, payload)
    if (poolChanged) exam.OfflineQuestionIds = []
    await exam.save()
    return successResponse(res, exam, 'Exam updated')
  } catch (error) {
    return errorResponse(res, 'Failed to update exam', 500)
  }
}

const deleteExam = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const examId = req.body.examId || req.query.examId
    const exam = await OnlineExam.findOneAndDelete({ _id: examId, InstutionCode: schoolOf(req) })
    if (!exam) return errorResponse(res, 'Exam not found', 404)
    return successResponse(res, null, 'Exam removed')
  } catch (error) {
    return errorResponse(res, 'Failed to remove exam', 500)
  }
}

const preparePaper = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const exam = await OnlineExam.findOne({ _id: req.body.examId, InstutionCode: schoolOf(req) })
    if (!exam) return errorResponse(res, 'Exam not found', 404)

    // Prefer curated PaperItems (new paper-builder flow).
    if (Array.isArray(exam.PaperItems) && exam.PaperItems.length) {
      const questions = await loadQuestionsByIds(exam.PaperItems.map((item) => item.Question_Id))
      const view = paperView(exam, questions)
      const includeAnswers = req.body.includeAnswers === true || req.body.includeAnswers === 'true'
      if (!includeAnswers) {
        view.questions = view.questions.map(({ CorrectOption, ...rest }) => rest)
      }
      return successResponse(res, view, 'Question paper prepared')
    }

    const pool = await OnlineExamQuestion.find(poolQuery(exam)).sort({ createdAt: 1 })
    if (pool.length < exam.QuestionCount) {
      return errorResponse(
        res,
        `This paper needs ${exam.QuestionCount} questions, but only ${pool.length} match this class and subject`,
        400
      )
    }

    const shuffleFlag = req.body.shuffle === undefined
      ? exam.ShuffleQuestions !== false
      : req.body.shuffle === true || req.body.shuffle === 'true'
    const requestedIds = Array.isArray(req.body.questionIds)
      ? req.body.questionIds.map((id) => String(id || '').trim()).filter(Boolean)
      : []

    let ids = exam.OfflineQuestionIds || []
    if (requestedIds.length) {
      const poolIds = new Set(pool.map((question) => String(question._id)))
      const selected = requestedIds.filter((id) => poolIds.has(id) && mongoose.Types.ObjectId.isValid(id))
      if (!selected.length) {
        return errorResponse(res, 'Choose valid questions from this exam pool', 400)
      }
      ids = selected.map((id) => new mongoose.Types.ObjectId(id))
      exam.OfflineQuestionIds = ids
      await exam.save()
    } else if (req.body.reshuffle === true || req.body.reshuffle === 'true' || !ids.length) {
      ids = pickQuestions(pool, exam.QuestionCount, { shuffleQuestions: shuffleFlag }).map((question) => question._id)
      exam.OfflineQuestionIds = ids
      await exam.save()
    }

    const questions = await loadQuestionsByIds(ids)
    const includeAnswers = req.body.includeAnswers === true || req.body.includeAnswers === 'true'
    return successResponse(res, {
      exam: {
        _id: exam._id,
        Title: exam.Title,
        ExamName: exam.ExamName || exam.Title,
        ExamType: exam.ExamType || '',
        Class: exam.Class,
        Section: exam.Section,
        Subject: exam.Subject,
        DurationMinutes: exam.DurationMinutes,
        Instructions: exam.Instructions,
        QuestionCount: questions.length,
        ShuffleQuestions: shuffleFlag,
        Mode: exam.Mode,
      },
      questions: questions.map((question) => (
        includeAnswers
          ? { ...publicQuestion(question), CorrectOption: question.CorrectOption || '' }
          : publicQuestion(question)
      )),
      totalMarks: questions.reduce((sum, question) => sum + (Number(question.Marks) || 0), 0),
      shuffled: shuffleFlag,
    }, 'Question paper prepared')
  } catch (error) {
    return errorResponse(res, 'Failed to prepare the question paper', 500)
  }
}

const getAttempts = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const examId = req.query.examId
    if (!examId) return errorResponse(res, 'Exam is required', 400)
    const attempts = await OnlineExamAttempt.find({
      InstutionCode: schoolOf(req),
      Exam_Id: examId,
    }).sort({ createdAt: -1 }).lean()
    return successResponse(res, attempts, 'Attempts retrieved successfully')
  } catch (error) {
    return errorResponse(res, 'Failed to fetch attempts', 500)
  }
}

const getAttemptDetail = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const attempt = await OnlineExamAttempt.findOne({
      _id: req.query.attemptId,
      InstutionCode: schoolOf(req),
    })
    if (!attempt) return errorResponse(res, 'Attempt not found', 404)
    const questions = await loadAttemptQuestions(attempt)
    return successResponse(res, attemptView(attempt, questions, { includeAnswers: true }), 'Attempt retrieved')
  } catch (error) {
    return errorResponse(res, 'Failed to fetch the attempt', 500)
  }
}

const gradeAttempt = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const attempt = await OnlineExamAttempt.findOne({
      _id: req.body.attemptId,
      InstutionCode: schoolOf(req),
    })
    if (!attempt) return errorResponse(res, 'Attempt not found', 404)
    if (attempt.Status === 'InProgress') return errorResponse(res, 'This exam is still in progress', 400)
    const questions = await loadAttemptQuestions(attempt)
    const awards = new Map(
      (Array.isArray(req.body.awards) ? req.body.awards : []).map((award) => [
        String(award.questionId),
        Math.max(0, Number(award.awardedMarks) || 0),
      ])
    )
    const answers = (attempt.Answers || []).map((answer) => ({
      Question_Id: answer.Question_Id,
      SelectedOption: answer.SelectedOption,
      LongAnswer: answer.LongAnswer,
      AwardedMarks: answer.AwardedMarks,
    }))
    questions.forEach((question) => {
      if (question.Type !== 'long') return
      if (!awards.has(String(question._id))) return
      const marks = Math.min(Number(question.Marks) || 0, awards.get(String(question._id)))
      const existing = answers.find((answer) => String(answer.Question_Id) === String(question._id))
      if (existing) existing.AwardedMarks = marks
      else {
        answers.push({
          Question_Id: question._id,
          SelectedOption: '',
          LongAnswer: '',
          AwardedMarks: marks,
        })
      }
    })
    const scored = scoreAnswers(questions, answers)
    attempt.Answers = answers
    attempt.McqScore = scored.mcqScore
    attempt.LongScore = scored.longScore
    attempt.TotalScore = scored.totalScore
    attempt.MaxScore = scored.maxScore
    await attempt.save()
    return successResponse(res, attemptView(attempt, questions, { includeAnswers: true }), 'Marks saved')
  } catch (error) {
    return errorResponse(res, 'Failed to save marks', 500)
  }
}

const loadOwnStudent = async (req) => {
  const resolved = resolveOwnStudentRegistration(req, req.query.registrationNumber || req.body.registrationNumber)
  if (resolved.error) return { error: resolved.error }
  const student = await studentModel.findOne({
    InstutionCode: schoolOf(req),
    Registration_Number: resolved.registrationNumber,
  }).select('First_Name Last_Name Class Class_Code Section SectionCode Registration_Number Status')
  if (!student || student.Status === false) {
    return { error: { status: 404, message: 'Student record was not found' } }
  }
  return { student }
}

const examIsOpen = (exam) => {
  const now = Date.now()
  if (exam.StartsAt && new Date(exam.StartsAt).getTime() > now) return false
  if (exam.EndsAt && new Date(exam.EndsAt).getTime() < now) return false
  return true
}

const getMyExams = async (req, res) => {
  try {
    if (!schoolOf(req)) return errorResponse(res, 'Institution context not found', 401)
    const loaded = await loadOwnStudent(req)
    if (loaded.error) return errorResponse(res, loaded.error.message, loaded.error.status)
    const { student } = loaded
    const exams = await OnlineExam.find({
      InstutionCode: schoolOf(req),
      Status: 'Published',
      Mode: { $in: ['online', 'both'] },
    }).sort({ createdAt: -1 }).lean()
    const visible = exams.filter((exam) => classMatch(exam, student) && sectionMatch(exam, student))
    const attempts = await OnlineExamAttempt.find({
      InstutionCode: schoolOf(req),
      Registration_Number: student.Registration_Number,
      Exam_Id: { $in: visible.map((exam) => exam._id) },
    }).lean()
    const attemptByExam = new Map(attempts.map((attempt) => [String(attempt.Exam_Id), attempt]))
    return successResponse(res, visible.map((exam) => {
      const attempt = attemptByExam.get(String(exam._id))
      return {
        _id: exam._id,
        Title: exam.Title,
        ExamName: exam.ExamName || exam.Title,
        ExamType: exam.ExamType || '',
        Class: exam.Class,
        Section: exam.Section,
        Subject: exam.Subject,
        QuestionType: exam.QuestionType,
        DurationMinutes: exam.DurationMinutes,
        QuestionCount: (exam.PaperItems || []).length || exam.QuestionCount,
        Instructions: exam.Instructions,
        StartsAt: exam.StartsAt,
        EndsAt: exam.EndsAt,
        open: examIsOpen(exam),
        attempt: attempt
          ? {
              attemptId: attempt._id,
              status: attempt.Status,
              endsAt: attempt.EndsAt,
              totalScore: attempt.TotalScore,
              maxScore: attempt.MaxScore,
              mcqScore: attempt.McqScore,
              longScore: attempt.LongScore,
            }
          : null,
      }
    }), 'Exams retrieved successfully')
  } catch (error) {
    return errorResponse(res, 'Failed to fetch exams', 500)
  }
}

const buildOnlineSet = async (exam) => {
  if (Array.isArray(exam.PaperItems) && exam.PaperItems.length) {
    const questions = await loadQuestionsByIds(exam.PaperItems.map((item) => item.Question_Id))
    if (!questions.length) return { error: 'This exam paper has no questions' }
    return { questions: applyPaperMarks(questions, exam.PaperItems) }
  }
  const pool = await OnlineExamQuestion.find(poolQuery(exam)).sort({ createdAt: 1 })
  if (pool.length < exam.QuestionCount) {
    return { error: `This exam needs ${exam.QuestionCount} questions, but only ${pool.length} are available` }
  }
  const picked = pickQuestions(pool, exam.QuestionCount, { shuffleQuestions: exam.ShuffleQuestions })
  return { questions: picked }
}

const loadAttemptQuestions = async (attempt) => {
  const exam = await OnlineExam.findById(attempt.Exam_Id).lean()
  const questions = await loadQuestionsByIds(attempt.QuestionIds)
  return applyPaperMarks(questions, exam?.PaperItems || [])
}

const startExam = async (req, res) => {
  try {
    if (!schoolOf(req)) return errorResponse(res, 'Institution context not found', 401)
    const loaded = await loadOwnStudent(req)
    if (loaded.error) return errorResponse(res, loaded.error.message, loaded.error.status)
    const { student } = loaded
    if (!mongoose.Types.ObjectId.isValid(req.body.examId)) return errorResponse(res, 'Exam not found', 404)
    const exam = await OnlineExam.findOne({
      _id: req.body.examId,
      InstutionCode: schoolOf(req),
      Status: 'Published',
    })
    if (!exam || !['online', 'both'].includes(exam.Mode)) return errorResponse(res, 'This exam is not available online', 404)
    if (!classMatch(exam, student) || !sectionMatch(exam, student)) {
      return errorResponse(res, 'This exam is not assigned to your class', 403)
    }

    let attempt = await OnlineExamAttempt.findOne({
      Exam_Id: exam._id,
      Registration_Number: student.Registration_Number,
    })

    if (attempt && attempt.Status !== 'InProgress') {
      const questions = await loadAttemptQuestions(attempt)
      return successResponse(res, {
        examTitle: exam.Title,
        subject: exam.Subject,
        instructions: exam.Instructions,
        ...attemptView(attempt, questions),
      }, 'Exam already submitted')
    }

    if (attempt && new Date(attempt.EndsAt).getTime() <= Date.now()) {
      const questions = await loadAttemptQuestions(attempt)
      await finishAttempt(attempt, questions, attempt.Answers)
      return successResponse(res, {
        examTitle: exam.Title,
        subject: exam.Subject,
        instructions: exam.Instructions,
        ...attemptView(attempt, questions),
      }, 'Time is up. Your exam has been submitted')
    }

    if (!attempt) {
      if (!examIsOpen(exam)) return errorResponse(res, 'This exam is not open right now', 400)
      const built = await buildOnlineSet(exam)
      if (built.error) return errorResponse(res, built.error, 400)
      const endsAt = new Date(Date.now() + exam.DurationMinutes * 60 * 1000)
      try {
        attempt = await OnlineExamAttempt.create({
          InstutionCode: schoolOf(req),
          Exam_Id: exam._id,
          Registration_Number: student.Registration_Number,
          StudentName: `${student.First_Name || ''} ${student.Last_Name || ''}`.trim(),
          Class: student.Class || '',
          QuestionIds: built.questions.map((question) => question._id),
          Answers: [],
          StartedAt: new Date(),
          EndsAt: endsAt,
          Status: 'InProgress',
          MaxScore: built.questions.reduce((sum, question) => sum + (Number(question.Marks) || 0), 0),
        })
      } catch (error) {
        if (error?.code !== 11000) throw error
        attempt = await OnlineExamAttempt.findOne({
          Exam_Id: exam._id,
          Registration_Number: student.Registration_Number,
        })
      }
    }

    const questions = await loadAttemptQuestions(attempt)
    return successResponse(res, {
      examTitle: exam.Title,
      subject: exam.Subject,
      instructions: exam.Instructions,
      durationMinutes: exam.DurationMinutes,
      ...attemptView(attempt, questions),
    }, 'Exam started')
  } catch (error) {
    return errorResponse(res, 'Failed to start the exam', 500)
  }
}

const saveOrSubmit = async (req, res, forceSubmit) => {
  try {
    if (!schoolOf(req)) return errorResponse(res, 'Institution context not found', 401)
    const loaded = await loadOwnStudent(req)
    if (loaded.error) return errorResponse(res, loaded.error.message, loaded.error.status)
    const attempt = await OnlineExamAttempt.findOne({
      _id: req.body.attemptId,
      InstutionCode: schoolOf(req),
      Registration_Number: loaded.student.Registration_Number,
    })
    if (!attempt) return errorResponse(res, 'Exam attempt not found', 404)
    const questions = await loadAttemptQuestions(attempt)
    if (attempt.Status !== 'InProgress') {
      return successResponse(res, attemptView(attempt, questions), 'Exam already submitted')
    }
    const answers = mergeStudentAnswers(attempt.Answers, req.body.answers, attempt.QuestionIds)
    const expired = new Date(attempt.EndsAt).getTime() <= Date.now()
    if (forceSubmit || expired) {
      await finishAttempt(attempt, questions, answers)
      return successResponse(
        res,
        attemptView(attempt, questions),
        expired ? 'Time is up. Your answers were saved and the exam has ended' : 'Exam submitted'
      )
    }
    attempt.Answers = answers
    await attempt.save()
    return successResponse(res, {
      saved: true,
      serverNow: new Date().toISOString(),
      endsAt: attempt.EndsAt,
    }, 'Answers saved')
  } catch (error) {
    return errorResponse(res, 'Failed to save the exam', 500)
  }
}

const saveAnswers = (req, res) => saveOrSubmit(req, res, false)
const submitExam = (req, res) => saveOrSubmit(req, res, true)

module.exports = {
  getQuestions,
  createQuestion,
  updateQuestion,
  deleteQuestion,
  getExams,
  createExam,
  updateExam,
  deleteExam,
  createPaper,
  getPaper,
  schedulePaper,
  preparePaper,
  getAttempts,
  getAttemptDetail,
  gradeAttempt,
  getMyExams,
  startExam,
  saveAnswers,
  submitExam,
}
