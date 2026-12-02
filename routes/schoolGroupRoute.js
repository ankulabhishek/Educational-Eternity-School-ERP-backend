const express = require('express')
const router = express.Router()
const authenticate = require('../middleware/authenticate')
const { requireSuperAdmin } = require('../middleware/authorize')
const groups = require('../controller/schoolGroupController')

router.get('/management-users', authenticate, requireSuperAdmin, groups.listManagement)
router.post('/management-users', authenticate, requireSuperAdmin, groups.createManagement)
router.delete('/management-users/:userId', authenticate, requireSuperAdmin, groups.removeManagement)
router.post('/:id/assign/:userId', authenticate, requireSuperAdmin, groups.assignUser)
router.post('/:id/unassign/:userId', authenticate, requireSuperAdmin, groups.unassignUser)
router.get('/', authenticate, requireSuperAdmin, groups.index)
router.get('/:id', authenticate, requireSuperAdmin, groups.show)
router.post('/', authenticate, requireSuperAdmin, groups.save)
router.put('/:id', authenticate, requireSuperAdmin, groups.save)
router.delete('/:id', authenticate, requireSuperAdmin, groups.remove)

module.exports = router
