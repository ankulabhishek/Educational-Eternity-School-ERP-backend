const express = require('express')
const router = express.Router()
const authenticate = require('../middleware/authenticate')
const mobileAuth = require('../controller/mobileAuthController')
const mobileUpload = require('../controller/mobileUploadController')
const mobileAttendance = require('../controller/mobileAttendanceController')

// Separate mobile auth — no UserType selection required
router.post('/auth/login', mobileAuth.mobileLogin)
router.get('/auth/session', authenticate, mobileAuth.mobileSession)
router.get('/school-brand', authenticate, mobileAuth.schoolBrand)

router.get('/upload/folders', authenticate, mobileUpload.listFolders)
router.get('/upload/signed-url', authenticate, mobileUpload.signedFileUrl)
router.post(
  '/upload',
  authenticate,
  mobileUpload.uploadMiddleware,
  mobileUpload.uploadMobileFile
)

// Daily class attendance (mobile-only; does not change /attendenceRecord)
router.get('/attendance/dashboard', authenticate, mobileAttendance.dashboard)
router.get('/attendance/roster', authenticate, mobileAttendance.roster)
router.post('/attendance/mark-daily', authenticate, mobileAttendance.markDaily)
router.get('/attendance/class-history', authenticate, mobileAttendance.classHistory)
router.get('/attendance/session', authenticate, mobileAttendance.sessionDetail)
router.get('/attendance/class-students', authenticate, mobileAttendance.classStudents)
router.post('/attendance/notify-counts', authenticate, mobileAttendance.notifyCounts)
router.get('/attendance/student-history', authenticate, mobileAttendance.studentHistory)

// Online / offline exam desk (mobile-only prefix; web keeps /online-exam)
router.use('/online-exam', require('./mobileOnlineExamRoute'))

// Store analytics (mobile-only; web keeps /store)
router.use('/store', require('./mobileStoreRoute'))

// Daily extra / additional class scheduling (mobile-only)
router.use('/extra-classes', require('./mobileExtraClassRoute'))

// School-scoped audit logs (mobile-only; web keeps /audit-logs)
router.use('/audit-logs', require('./mobileAuditLogRoute'))

// Superadmin feature and WhatsApp switches (mobile-only; web keeps /onboard/.../features)
router.use('/feature-control', require('./mobileFeatureControlRoute'))

module.exports = router
