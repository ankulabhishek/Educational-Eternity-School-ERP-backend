const express = require('express')
const router = express.Router()
const authenticate = require('../middleware/authenticate')
const ctrl = require('../controller/mobileAuditLogController')

router.get('/', authenticate, ctrl.list)
router.delete('/', authenticate, ctrl.destroyMany)
router.delete('/:id', authenticate, ctrl.destroy)

module.exports = router
