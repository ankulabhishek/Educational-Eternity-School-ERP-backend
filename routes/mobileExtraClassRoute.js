const express = require('express')
const router = express.Router()
const authenticate = require('../middleware/authenticate')
const ctrl = require('../controller/mobileExtraClassController')

router.get('/', authenticate, ctrl.list)
router.get('/:id', authenticate, ctrl.show)
router.post('/', authenticate, ctrl.store)
router.patch('/:id', authenticate, ctrl.update)
router.put('/:id', authenticate, ctrl.update)
router.delete('/:id', authenticate, ctrl.destroy)

module.exports = router
