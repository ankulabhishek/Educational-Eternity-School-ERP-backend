const express = require('express')
const router = express.Router()
const authenticate = require('../middleware/authenticate')
const { requireSuperAdmin } = require('../middleware/authorize')
const accounts = require('../controller/erpAccountController')

router.use(authenticate, requireSuperAdmin)

router.get('/summary', accounts.summary)
router.get('/audit-pack', accounts.auditPack)

router.get('/subscriptions', accounts.listSubscriptions)
router.post('/subscriptions', accounts.createSubscription)
router.patch('/subscriptions/:id', accounts.updateSubscription)
router.delete('/subscriptions/:id', accounts.removeSubscription)

router.get('/payments', accounts.listPayments)
router.post('/payments', accounts.createPayment)
router.delete('/payments/:id', accounts.removePayment)

router.get('/expenses', accounts.listExpenses)
router.post('/expenses', accounts.createExpense)
router.patch('/expenses/:id', accounts.updateExpense)
router.delete('/expenses/:id', accounts.removeExpense)

module.exports = router
