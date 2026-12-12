const express = require('express')
const router = express.Router()
const authenticate = require('../middleware/authenticate')
const ctrl = require('../controller/classTeacherFeeController')

router.get('/access', authenticate, ctrl.access)
router.get('/', authenticate, ctrl.list)

module.exports = router
