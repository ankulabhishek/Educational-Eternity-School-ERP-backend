/**
 * Mobile-only school store analytics.
 * Does not change /store/* web routes.
 */
const { StoreItem, StoreSale } = require('../models/storeModel')
const { successResponse, errorResponse } = require('../utils/response')

const schoolOf = (req) => String(req.user?.InstutionCode || '').trim()

const roundMoney = (n) => Math.round((Number(n) || 0) * 100) / 100

const startOfDay = (d = new Date()) => {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x
}

const endOfDay = (d = new Date()) => {
  const x = new Date(d)
  x.setHours(23, 59, 59, 999)
  return x
}

const addDays = (d, n) => {
  const x = new Date(d)
  x.setDate(x.getDate() + n)
  return x
}

const addMonths = (d, n) => {
  const x = new Date(d)
  x.setMonth(x.getMonth() + n)
  return x
}

/** Resolve analysis window from period query. */
const resolveRange = (query = {}) => {
  const period = String(query.period || 'month').trim().toLowerCase()
  const now = new Date()
  let from = startOfDay(now)
  let to = endOfDay(now)
  let label = 'Today'

  switch (period) {
    case 'today':
      label = 'Today'
      break
    case 'week':
    case '1week':
      from = startOfDay(addDays(now, -6))
      label = 'Last 7 days'
      break
    case 'month':
    case '1month':
      from = startOfDay(addDays(now, -29))
      label = 'Last 30 days'
      break
    case 'selectedmonth':
    case 'selected_month': {
      const raw = String(query.month || query.Month || '').trim()
      const match = raw.match(/^(\d{4})-(\d{1,2})$/)
      if (!match) {
        return { error: 'Choose a month as YYYY-MM' }
      }
      const year = Number(match[1])
      const month = Number(match[2]) - 1
      from = new Date(year, month, 1, 0, 0, 0, 0)
      to = new Date(year, month + 1, 0, 23, 59, 59, 999)
      label = from.toLocaleString('en-IN', { month: 'long', year: 'numeric' })
      break
    }
    case '3month':
    case '3months':
      from = startOfDay(addMonths(now, -3))
      label = 'Last 3 months'
      break
    case '6month':
    case '6months':
      from = startOfDay(addMonths(now, -6))
      label = 'Last 6 months'
      break
    case '1year':
    case 'year':
      from = startOfDay(addMonths(now, -12))
      label = 'Last 12 months'
      break
    default:
      from = startOfDay(addDays(now, -29))
      label = 'Last 30 days'
  }

  return { period, from, to, label }
}

const requireStaff = (req, res) => {
  if (!schoolOf(req)) {
    errorResponse(res, 'Institution context not found', 401)
    return false
  }
  if (String(req.user?.UserType || '').trim().toLowerCase() === 'student') {
    errorResponse(res, 'Students cannot open store analytics', 403)
    return false
  }
  return true
}

const loadSalesInRange = async (instutionCode, from, to) =>
  StoreSale.find({
    InstutionCode: instutionCode,
    Status: 'Completed',
    SaleDate: { $gte: from, $lte: to },
  })
    .sort({ SaleDate: -1 })
    .lean()

const buildAnalysis = async (instutionCode, from, to) => {
  const [sales, items] = await Promise.all([
    loadSalesInRange(instutionCode, from, to),
    StoreItem.find({ InstutionCode: instutionCode }).select('_id CostPrice Name Category ItemCode').lean(),
  ])
  const costById = new Map(items.map((item) => [String(item._id), Number(item.CostPrice) || 0]))

  let revenue = 0
  let collected = 0
  let pending = 0
  let cost = 0
  const byItem = new Map()
  const byCategory = new Map()
  const byDay = new Map()
  const soldLines = []

  sales.forEach((sale) => {
    revenue += Number(sale.GrandTotal) || 0
    collected += Number(sale.PaidAmount) || 0
    pending += Number(sale.BalanceAmount) || 0
    const dayKey = new Date(sale.SaleDate).toISOString().slice(0, 10)
    const day = byDay.get(dayKey) || { date: dayKey, bills: 0, revenue: 0, collected: 0 }
    day.bills += 1
    day.revenue += Number(sale.GrandTotal) || 0
    day.collected += Number(sale.PaidAmount) || 0
    byDay.set(dayKey, day)

    ;(Array.isArray(sale.Items) ? sale.Items : []).forEach((line) => {
      const qty = Number(line.Qty) || 0
      const lineRevenue = Number(line.LineTotal) || qty * (Number(line.UnitPrice) || 0)
      const unitCost = costById.get(String(line.ItemId)) || 0
      const lineCost = unitCost * qty
      cost += lineCost

      const itemKey = String(line.ItemId || line.ItemCode || line.Name)
      const itemRow = byItem.get(itemKey) || {
        ItemId: line.ItemId,
        ItemCode: line.ItemCode || '',
        Name: line.Name || '',
        Category: line.Category || '',
        Qty: 0,
        Revenue: 0,
        Cost: 0,
      }
      itemRow.Qty += qty
      itemRow.Revenue += lineRevenue
      itemRow.Cost += lineCost
      byItem.set(itemKey, itemRow)

      const cat = String(line.Category || 'Other')
      const catRow = byCategory.get(cat) || { Category: cat, Qty: 0, Revenue: 0, Cost: 0 }
      catRow.Qty += qty
      catRow.Revenue += lineRevenue
      catRow.Cost += lineCost
      byCategory.set(cat, catRow)

      soldLines.push({
        SaleId: sale._id,
        BillNo: sale.BillNo,
        SaleDate: sale.SaleDate,
        Buyer: sale.StudentName || sale.BuyerName || sale.BuyerType || 'Walk-in',
        RegistrationNumber: sale.RegistrationNumber || '',
        ItemId: line.ItemId,
        ItemCode: line.ItemCode || '',
        Name: line.Name || '',
        Category: line.Category || '',
        Size: line.Size || '',
        Qty: qty,
        UnitPrice: Number(line.UnitPrice) || 0,
        LineTotal: lineRevenue,
        UnitCost: unitCost,
        LineCost: roundMoney(lineCost),
        LineProfit: roundMoney(lineRevenue - lineCost),
        PaymentStatus: sale.PaymentStatus,
      })
    })
  })

  const mapProfit = (row) => ({
    ...row,
    Revenue: roundMoney(row.Revenue),
    Cost: roundMoney(row.Cost),
    Profit: roundMoney(row.Revenue - row.Cost),
  })

  const itemStats = [...byItem.values()].map(mapProfit).sort((a, b) => b.Revenue - a.Revenue)
  const categoryStats = [...byCategory.values()].map(mapProfit).sort((a, b) => b.Revenue - a.Revenue)
  const daily = [...byDay.values()]
    .map((row) => ({
      ...row,
      revenue: roundMoney(row.revenue),
      collected: roundMoney(row.collected),
    }))
    .sort((a, b) => a.date.localeCompare(b.date))

  return {
    summary: {
      bills: sales.length,
      revenue: roundMoney(revenue),
      collected: roundMoney(collected),
      pending: roundMoney(pending),
      cost: roundMoney(cost),
      profit: roundMoney(revenue - cost),
      marginPercent: revenue > 0 ? roundMoney(((revenue - cost) * 100) / revenue) : 0,
    },
    items: itemStats,
    categories: categoryStats,
    daily,
    soldLines,
    sales: sales.map((sale) => ({
      _id: sale._id,
      BillNo: sale.BillNo,
      SaleDate: sale.SaleDate,
      Buyer: sale.StudentName || sale.BuyerName || sale.BuyerType || 'Walk-in',
      RegistrationNumber: sale.RegistrationNumber || '',
      ClassName: sale.ClassName || '',
      GrandTotal: sale.GrandTotal,
      PaidAmount: sale.PaidAmount,
      BalanceAmount: sale.BalanceAmount,
      PaymentStatus: sale.PaymentStatus,
      PaymentMode: sale.PaymentMode,
      ItemCount: (sale.Items || []).reduce((sum, line) => sum + (Number(line.Qty) || 0), 0),
      Items: sale.Items || [],
    })),
  }
}

const analysis = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const range = resolveRange(req.query)
    if (range.error) return errorResponse(res, range.error, 400)
    const data = await buildAnalysis(schoolOf(req), range.from, range.to)
    return successResponse(
      res,
      {
        period: range.period,
        label: range.label,
        from: range.from.toISOString(),
        to: range.to.toISOString(),
        ...data,
      },
      'Store analysis retrieved'
    )
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to load store analysis', 500)
  }
}

/** Sold item lines for the selected period (detail list). */
const soldItems = async (req, res) => {
  try {
    if (!requireStaff(req, res)) return null
    const range = resolveRange(req.query)
    if (range.error) return errorResponse(res, range.error, 400)
    const data = await buildAnalysis(schoolOf(req), range.from, range.to)
    return successResponse(
      res,
      {
        period: range.period,
        label: range.label,
        from: range.from.toISOString(),
        to: range.to.toISOString(),
        summary: data.summary,
        items: data.items,
        lines: data.soldLines,
      },
      'Sold items retrieved'
    )
  } catch (error) {
    return errorResponse(res, error.message || 'Failed to load sold items', 500)
  }
}

module.exports = {
  analysis,
  soldItems,
}
