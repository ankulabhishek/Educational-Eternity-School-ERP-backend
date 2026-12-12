const express = require('express')
const router = express.Router()
const authenticate = require('../middleware/authenticate')
const { authorize } = require('../middleware/authorize')
const dashboard = require('../controller/groupDashboardController')

router.get('/summary', authenticate, authorize('Management', 'SuperAdmin'), dashboard.summary)
router.get('/features', authenticate, authorize('Management', 'SuperAdmin'), dashboard.groupFeatures)
router.get('/analyser', authenticate, authorize('Management', 'SuperAdmin'), dashboard.groupAnalyser)
router.get(
  '/school/:code/student/:reg',
  authenticate,
  authorize('Management', 'SuperAdmin'),
  dashboard.studentFeeHistory
)
router.get(
  '/school/:code/salary',
  authenticate,
  authorize('Management', 'SuperAdmin'),
  dashboard.schoolSalary
)
router.get('/school/:code', authenticate, authorize('Management', 'SuperAdmin'), dashboard.schoolOverview)

module.exports = router
