/**
 * Mobile-only store analytics routes.
 * Web continues to use /store/* unchanged.
 */
const express = require('express')
const router = express.Router()
const authenticate = require('../middleware/authenticate')
const ctrl = require('../controller/mobileStoreController')

router.get('/analysis', authenticate, ctrl.analysis)
router.get('/sold-items', authenticate, ctrl.soldItems)

module.exports = router
