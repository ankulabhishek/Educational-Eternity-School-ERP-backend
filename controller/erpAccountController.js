const { ErpSubscription, ErpPayment, ErpExpense } = require('../models/erpAccountModel')
const Instution = require('../models/InstutionModel')

const money = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100
const percent = (part, whole) => (whole > 0 ? money((part / whole) * 100) : 0)

const actorName = (user) =>
  [user?.FirstName, user?.LastName].filter(Boolean).join(' ').trim() || user?.UserName || 'SuperAdmin'

const parseDate = (value) => {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

const periodBounds = (from, to) => {
  const start = parseDate(from)
  const end = parseDate(to)
  if (end) end.setHours(23, 59, 59, 999)
  return { start, end }
}

const inRange = (date, start, end) => {
  if (!date) return false
  const value = new Date(date).getTime()
  if (start && value < start.getTime()) return false
  if (end && value > end.getTime()) return false
  return true
}

const summary = async (req, res) => {
  try {
    const { start, end } = periodBounds(req.query.from, req.query.to)
    const [subscriptions, payments, expenses, schools] = await Promise.all([
      ErpSubscription.find().sort({ createdAt: -1 }).lean(),
      ErpPayment.find().sort({ PaidOn: -1 }).lean(),
      ErpExpense.find().sort({ SpentOn: -1 }).lean(),
      Instution.find().select('Instution_Id Instution_Name Status').lean(),
    ])

    const periodPayments = payments.filter((row) => inRange(row.PaidOn, start, end))
    const periodExpenses = expenses.filter((row) => inRange(row.SpentOn, start, end))
    const periodSubs = subscriptions.filter((row) => {
      if (!start && !end) return true
      return inRange(row.StartDate, start, end) || inRange(row.EndDate, start, end) || row.Status === 'Active'
    })

    const contracted = money(periodSubs.reduce((sum, row) => sum + Number(row.Amount || 0), 0))
    const collected = money(periodPayments.reduce((sum, row) => sum + Number(row.Amount || 0), 0))
    const spent = money(periodExpenses.reduce((sum, row) => sum + Number(row.Amount || 0), 0))
    const pending = money(Math.max(contracted - collected, 0))
    const profit = money(collected - spent)
    const isProfit = profit >= 0

    const expenseByCategory = {}
    periodExpenses.forEach((row) => {
      const key = row.Category || 'Other'
      expenseByCategory[key] = money((expenseByCategory[key] || 0) + Number(row.Amount || 0))
    })

    const paidByCustomer = {}
    periodPayments.forEach((row) => {
      const key = row.CustomerName || 'Unknown'
      paidByCustomer[key] = money((paidByCustomer[key] || 0) + Number(row.Amount || 0))
    })

    const customerRows = Object.keys({
      ...Object.fromEntries(periodSubs.map((row) => [row.CustomerName, true])),
      ...paidByCustomer,
    }).map((name) => {
      const due = money(
        periodSubs.filter((row) => row.CustomerName === name).reduce((sum, row) => sum + Number(row.Amount || 0), 0)
      )
      const paid = paidByCustomer[name] || 0
      return {
        customerName: name,
        contracted: due,
        collected: paid,
        pending: money(Math.max(due - paid, 0)),
      }
    })

    return res.json({
      success: true,
      data: {
        period: { from: start || null, to: end || null },
        totals: {
          schools: schools.length,
          activeSubscriptions: subscriptions.filter((row) => row.Status === 'Active').length,
          contracted,
          collected,
          pending,
          expenses: spent,
          profit,
          profitPercentOfRevenue: percent(Math.abs(profit), collected),
          profitPercentOfContracted: percent(Math.abs(profit), contracted),
          expensePercentOfRevenue: percent(spent, collected),
          collectionPercent: percent(collected, contracted),
          isProfit,
          resultLabel: isProfit ? 'Profit' : 'Loss',
        },
        expenseByCategory: Object.entries(expenseByCategory)
          .map(([category, amount]) => ({ category, amount }))
          .sort((a, b) => b.amount - a.amount),
        customers: customerRows.sort((a, b) => b.pending - a.pending || b.collected - a.collected),
        schools: schools.map((row) => ({
          code: row.Instution_Id,
          name: row.Instution_Name,
          status: row.Status === true,
        })),
      },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load account summary' })
  }
}

const listSubscriptions = async (req, res) => {
  try {
    const query = {}
    if (req.query.status) query.Status = req.query.status
    if (req.query.institutionCode) query.InstitutionCode = String(req.query.institutionCode).trim()
    if (req.query.clientType === 'Direct client' || req.query.clientType === 'Partner client') {
      query.ClientType = req.query.clientType
    }
    const rows = await ErpSubscription.find(query).sort({ createdAt: -1 }).lean()
    return res.json({ success: true, data: rows })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load subscriptions' })
  }
}

const createSubscription = async (req, res) => {
  try {
    const amount = Number(req.body.Amount)
    const startDate = parseDate(req.body.StartDate)
    if (!String(req.body.CustomerName || '').trim() || !String(req.body.PlanName || '').trim() || !startDate || !(amount >= 0)) {
      return res.status(400).json({ success: false, message: 'Customer, plan, start date, and amount are required' })
    }
    const clientType =
      req.body.ClientType === 'Partner client' ? 'Partner client' : 'Direct client'
    const row = await ErpSubscription.create({
      CustomerName: String(req.body.CustomerName).trim(),
      InstitutionCode: String(req.body.InstitutionCode || '').trim(),
      ClientType: clientType,
      PlanName: String(req.body.PlanName).trim(),
      BillingCycle: req.body.BillingCycle || 'Yearly',
      Amount: money(amount),
      StartDate: startDate,
      EndDate: parseDate(req.body.EndDate) || undefined,
      Status: req.body.Status || 'Active',
      Notes: String(req.body.Notes || '').trim(),
      CreatedBy: actorName(req.user),
    })
    return res.status(201).json({ success: true, message: 'Subscription saved', data: row })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not save subscription' })
  }
}

const updateSubscription = async (req, res) => {
  try {
    const row = await ErpSubscription.findById(req.params.id)
    if (!row) return res.status(404).json({ success: false, message: 'Subscription not found' })
    if (req.body.CustomerName != null) row.CustomerName = String(req.body.CustomerName).trim()
    if (req.body.InstitutionCode != null) row.InstitutionCode = String(req.body.InstitutionCode).trim()
    if (req.body.ClientType != null) {
      row.ClientType = req.body.ClientType === 'Partner client' ? 'Partner client' : 'Direct client'
    }
    if (req.body.PlanName != null) row.PlanName = String(req.body.PlanName).trim()
    if (req.body.BillingCycle != null) row.BillingCycle = req.body.BillingCycle
    if (req.body.Amount != null) row.Amount = money(req.body.Amount)
    if (req.body.StartDate != null) row.StartDate = parseDate(req.body.StartDate) || row.StartDate
    if (req.body.EndDate != null) row.EndDate = parseDate(req.body.EndDate) || undefined
    if (req.body.Status != null) row.Status = req.body.Status
    if (req.body.Notes != null) row.Notes = String(req.body.Notes).trim()
    await row.save()
    return res.json({ success: true, message: 'Subscription updated', data: row })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not update subscription' })
  }
}

const removeSubscription = async (req, res) => {
  try {
    const row = await ErpSubscription.findByIdAndDelete(req.params.id)
    if (!row) return res.status(404).json({ success: false, message: 'Subscription not found' })
    return res.json({ success: true, message: 'Subscription removed' })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not remove subscription' })
  }
}

const listPayments = async (req, res) => {
  try {
    const query = {}
    if (req.query.customerName) query.CustomerName = new RegExp(`^${String(req.query.customerName).trim()}$`, 'i')
    const rows = await ErpPayment.find(query).sort({ PaidOn: -1 }).lean()
    return res.json({ success: true, data: rows })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load payments' })
  }
}

const createPayment = async (req, res) => {
  try {
    const amount = Number(req.body.Amount)
    const paidOn = parseDate(req.body.PaidOn) || new Date()
    if (!String(req.body.CustomerName || '').trim() || !(amount > 0)) {
      return res.status(400).json({ success: false, message: 'Customer and a positive amount are required' })
    }
    let subscriptionId = null
    if (req.body.SubscriptionId) {
      const sub = await ErpSubscription.findById(req.body.SubscriptionId).lean()
      if (!sub) return res.status(404).json({ success: false, message: 'Linked subscription not found' })
      subscriptionId = sub._id
    }
    const row = await ErpPayment.create({
      SubscriptionId: subscriptionId,
      CustomerName: String(req.body.CustomerName).trim(),
      InstitutionCode: String(req.body.InstitutionCode || '').trim(),
      Amount: money(amount),
      PaidOn: paidOn,
      Method: req.body.Method || 'UPI',
      ReceiptNo: String(req.body.ReceiptNo || '').trim(),
      Notes: String(req.body.Notes || '').trim(),
      CreatedBy: actorName(req.user),
    })
    return res.status(201).json({ success: true, message: 'Payment recorded', data: row })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not save payment' })
  }
}

const removePayment = async (req, res) => {
  try {
    const row = await ErpPayment.findByIdAndDelete(req.params.id)
    if (!row) return res.status(404).json({ success: false, message: 'Payment not found' })
    return res.json({ success: true, message: 'Payment removed' })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not remove payment' })
  }
}

const listExpenses = async (req, res) => {
  try {
    const query = {}
    if (req.query.category) query.Category = req.query.category
    if (req.query.paidByWhom) query.PaidByWhom = req.query.paidByWhom
    const rows = await ErpExpense.find(query).sort({ SpentOn: -1 }).lean()
    return res.json({ success: true, data: rows })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load expenses' })
  }
}

const createExpense = async (req, res) => {
  try {
    const amount = Number(req.body.Amount)
    const spentOn = parseDate(req.body.SpentOn) || new Date()
    if (!String(req.body.Title || '').trim() || !(amount > 0)) {
      return res.status(400).json({ success: false, message: 'Title and a positive amount are required' })
    }
    const row = await ErpExpense.create({
      Category: req.body.Category || 'Other',
      Title: String(req.body.Title).trim(),
      Amount: money(amount),
      SpentOn: spentOn,
      Vendor: String(req.body.Vendor || '').trim(),
      PaidByWhom: req.body.PaidByWhom || 'Prashant',
      PaymentMethod: req.body.PaymentMethod || 'UPI',
      Notes: String(req.body.Notes || '').trim(),
      CreatedBy: actorName(req.user),
    })
    return res.status(201).json({ success: true, message: 'Expense recorded', data: row })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not save expense' })
  }
}

const updateExpense = async (req, res) => {
  try {
    const row = await ErpExpense.findById(req.params.id)
    if (!row) return res.status(404).json({ success: false, message: 'Expense not found' })
    if (req.body.Category != null) row.Category = req.body.Category
    if (req.body.Title != null) row.Title = String(req.body.Title).trim()
    if (req.body.Amount != null) row.Amount = money(req.body.Amount)
    if (req.body.SpentOn != null) row.SpentOn = parseDate(req.body.SpentOn) || row.SpentOn
    if (req.body.Vendor != null) row.Vendor = String(req.body.Vendor).trim()
    if (req.body.PaidByWhom != null) row.PaidByWhom = req.body.PaidByWhom
    if (req.body.PaymentMethod != null) row.PaymentMethod = req.body.PaymentMethod
    if (req.body.Notes != null) row.Notes = String(req.body.Notes).trim()
    await row.save()
    return res.json({ success: true, message: 'Expense updated', data: row })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not update expense' })
  }
}

const removeExpense = async (req, res) => {
  try {
    const row = await ErpExpense.findByIdAndDelete(req.params.id)
    if (!row) return res.status(404).json({ success: false, message: 'Expense not found' })
    return res.json({ success: true, message: 'Expense removed' })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not remove expense' })
  }
}

const auditPack = async (req, res) => {
  try {
    const { start, end } = periodBounds(req.query.from, req.query.to)
    const [summaryRes, subscriptions, payments, expenses] = await Promise.all([
      (async () => {
        req.query = req.query || {}
        // reuse summary logic inline
        return null
      })(),
      ErpSubscription.find().sort({ createdAt: -1 }).lean(),
      ErpPayment.find().sort({ PaidOn: -1 }).lean(),
      ErpExpense.find().sort({ SpentOn: -1 }).lean(),
    ])
    void summaryRes

    const periodPayments = payments.filter((row) => inRange(row.PaidOn, start, end))
    const periodExpenses = expenses.filter((row) => inRange(row.SpentOn, start, end))
    const contracted = money(subscriptions.reduce((sum, row) => sum + Number(row.Amount || 0), 0))
    const collected = money(periodPayments.reduce((sum, row) => sum + Number(row.Amount || 0), 0))
    const spent = money(periodExpenses.reduce((sum, row) => sum + Number(row.Amount || 0), 0))
    const profit = money(collected - spent)

    return res.json({
      success: true,
      data: {
        generatedAt: new Date().toISOString(),
        period: { from: start || null, to: end || null },
        totals: {
          contracted,
          collected,
          pending: money(Math.max(contracted - collected, 0)),
          expenses: spent,
          profit,
          isProfit: profit >= 0,
          profitPercentOfRevenue: percent(Math.abs(profit), collected),
        },
        subscriptions,
        payments: periodPayments,
        expenses: periodExpenses,
      },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not build audit pack' })
  }
}

module.exports = {
  summary,
  listSubscriptions,
  createSubscription,
  updateSubscription,
  removeSubscription,
  listPayments,
  createPayment,
  removePayment,
  listExpenses,
  createExpense,
  updateExpense,
  removeExpense,
  auditPack,
}
