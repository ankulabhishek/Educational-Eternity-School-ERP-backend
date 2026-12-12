const express = require('express')
const router = express.Router()
const authenticate = require('../middleware/authenticate')
const concession = require('../controller/feeConcessionController')

router.get('/students', authenticate, concession.searchStudents)
router.get('/students-by-class', authenticate, concession.studentsByClass)
router.get('/', authenticate, concession.index)
router.get('/:registrationNumber', authenticate, concession.show)
router.put('/:registrationNumber', authenticate, concession.save)
router.delete('/:registrationNumber', authenticate, concession.remove)

module.exports = router
