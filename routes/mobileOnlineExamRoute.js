/**
 * Mobile-only online exam API.
 * Web continues to use /online-exam/* unchanged.
 */
const express = require('express')
const router = express.Router()
const authenticate = require('../middleware/authenticate')
const ctrl = require('../controller/mobileOnlineExamController')

router.get('/questions', authenticate, ctrl.getQuestions)
router.post('/questions', authenticate, ctrl.createQuestion)
router.patch('/questions', authenticate, ctrl.updateQuestion)
router.delete('/questions', authenticate, ctrl.deleteQuestion)

router.get('/exams', authenticate, ctrl.getExams)
router.post('/exams', authenticate, ctrl.createExam)
router.patch('/exams', authenticate, ctrl.updateExam)
router.delete('/exams', authenticate, ctrl.deleteExam)

router.post('/papers', authenticate, ctrl.createPaper)
router.get('/paper', authenticate, ctrl.getPaper)
router.post('/schedule-paper', authenticate, ctrl.schedulePaper)

router.get('/pool', authenticate, ctrl.poolStats)
router.post('/prepare-paper', authenticate, ctrl.preparePaper)
router.post('/paper-pdf', authenticate, ctrl.paperPdf)

router.get('/attempts', authenticate, ctrl.getAttempts)
router.get('/attempt', authenticate, ctrl.getAttemptDetail)
router.patch('/grade-attempt', authenticate, ctrl.gradeAttempt)

module.exports = router
