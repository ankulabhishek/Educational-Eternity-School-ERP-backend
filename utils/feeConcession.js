const roundMoney = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100

const toAmount = (value) => {
  const n = parseFloat(String(value ?? '').replace(/,/g, '').trim())
  return Number.isNaN(n) ? 0 : n
}

const clampPercent = (value) => Math.min(100, Math.max(0, toAmount(value)))

const cutFor = (gross, mode, value) => {
  const base = Math.max(0, toAmount(gross))
  if (base <= 0) return 0
  const kind = String(mode || '').trim().toLowerCase()
  if (kind === 'percent') return roundMoney(Math.min(base, (base * clampPercent(value)) / 100))
  if (kind === 'amount') return roundMoney(Math.min(base, Math.max(0, toAmount(value))))
  return 0
}

const normalizeConcession = (concession) => {
  if (!concession || concession.Active === false) return null
  const heads = (Array.isArray(concession.Heads) ? concession.Heads : [])
    .map((rule) => ({
      FeeKey: String(rule.FeeKey || rule.feeKey || '').trim(),
      Mode: String(rule.Mode || rule.mode || '').trim().toLowerCase(),
      Value: toAmount(rule.Value ?? rule.value),
    }))
    .filter((rule) => rule.FeeKey && (rule.Mode === 'percent' || rule.Mode === 'amount') && rule.Value > 0)
  const totalMode = String(concession.TotalMode || concession.totalMode || 'none').trim().toLowerCase()
  const totalValue = toAmount(concession.TotalValue ?? concession.totalValue)
  const totalActive = (totalMode === 'percent' || totalMode === 'amount') && totalValue > 0
  if (!heads.length && !totalActive) return null
  return {
    Heads: heads,
    TotalMode: totalActive ? totalMode : 'none',
    TotalValue: totalActive ? totalValue : 0,
  }
}

/**
 * Reduce each fee head by its own percent or amount, then take a percent or
 * amount off the remaining monthly total. Yearly heads are not part of the month total.
 */
const applyConcessionToHeads = (heads, concession) => {
  const config = normalizeConcession(concession)
  const source = Array.isArray(heads) ? heads : []
  if (!config) {
    return source.map((head) => ({
      ...head,
      gross: toAmount(head.amount),
      concession: 0,
      amount: toAmount(head.amount),
    }))
  }

  const rules = new Map(config.Heads.map((rule) => [rule.FeeKey, rule]))
  const adjusted = source.map((head) => {
    const gross = toAmount(head.amount)
    const rule = rules.get(head.key)
    const concessionAmount = rule ? cutFor(gross, rule.Mode, rule.Value) : 0
    return {
      ...head,
      gross,
      concession: concessionAmount,
      amount: roundMoney(Math.max(0, gross - concessionAmount)),
    }
  })

  const monthly = adjusted.filter((head) => head.frequency === 'monthly' && head.amount > 0)
  const monthlyBase = monthly.reduce((sum, head) => sum + head.amount, 0)
  const totalCut = cutFor(monthlyBase, config.TotalMode, config.TotalValue)
  if (totalCut > 0 && monthlyBase > 0) {
    let left = totalCut
    monthly.forEach((head, index) => {
      const share = index === monthly.length - 1
        ? left
        : roundMoney((totalCut * head.amount) / monthlyBase)
      const applied = roundMoney(Math.min(head.amount, share, left))
      head.amount = roundMoney(Math.max(0, head.amount - applied))
      head.concession = roundMoney(head.concession + applied)
      left = roundMoney(Math.max(0, left - applied))
    })
  }

  const monthlyHeads = adjusted.filter((head) => head.frequency === 'monthly')
  const grossMonthly = roundMoney(monthlyHeads.reduce((sum, head) => sum + head.gross, 0))
  const netMonthly = roundMoney(monthlyHeads.reduce((sum, head) => sum + head.amount, 0))
  return {
    heads: adjusted,
    meta: {
      grossMonthly,
      netMonthly,
      concessionAmount: roundMoney(Math.max(0, grossMonthly - netMonthly)),
    },
  }
}

const applyFeeConcession = (structure, concession) => {
  if (!structure) return structure
  if (structure.ConcessionMeta) return structure
  const config = normalizeConcession(concession)
  if (!config) return structure
  const { buildHeadsFromStructure, STANDARD_FEE_HEADS } = require('./feeHeads')
  const built = buildHeadsFromStructure(structure)
  const { heads, meta } = applyConcessionToHeads(built, config)
  const next = { ...structure }
  STANDARD_FEE_HEADS.forEach((head) => {
    const row = heads.find((item) => item.key === head.key && !item.isOtherSubtype)
    if (row) next[head.key] = String(row.amount)
  })
  if (built.some((head) => head.isOtherSubtype)) {
    const other = heads
      .filter((head) => head.isOtherSubtype && head.amount > 0)
      .map((head) => ({
        key: head.key,
        name: head.label,
        amount: head.amount,
        frequency: head.frequency,
      }))
    next.OtherFee = other.length ? JSON.stringify(other) : '[]'
  }
  next.ConcessionMeta = {
    ...meta,
    lines: heads.map((head) => ({
      key: head.key,
      label: head.label,
      frequency: head.frequency,
      gross: head.gross,
      concession: head.concession,
      net: head.amount,
    })),
  }
  return next
}

module.exports = {
  roundMoney,
  toAmount,
  cutFor,
  normalizeConcession,
  applyConcessionToHeads,
  applyFeeConcession,
}
