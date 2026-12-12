const express = require('express')
const router = express.Router()
const authenticate = require('../middleware/authenticate')
const ctrl = require('../controller/mobileFeatureControlController')

router.get('/', authenticate, ctrl.show)
router.patch('/', authenticate, ctrl.update)

module.exports = router
