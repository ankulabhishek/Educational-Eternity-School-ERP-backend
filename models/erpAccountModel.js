const mongoose = require('mongoose')

const money = {
  type: Number,
  required: true,
  min: 0,
  default: 0,
}

const erpSubscriptionSchema = new mongoose.Schema(
  {
    CustomerName: { type: String, required: true, trim: true },
    InstitutionCode: { type: String, default: '', index: true, trim: true },
    ClientType: {
      type: String,
      enum: ['Direct client', 'Partner client'],
      default: 'Direct client',
      index: true,
    },
    PlanName: { type: String, required: true, trim: true },
    BillingCycle: {
      type: String,
      enum: ['One-time', 'Monthly', 'Quarterly', 'Half-yearly', 'Yearly', 'Custom'],
      default: 'Yearly',
    },
    Amount: money,
    StartDate: { type: Date, required: true },
    EndDate: { type: Date },
    Status: {
      type: String,
      enum: ['Active', 'Paused', 'Expired', 'Cancelled'],
      default: 'Active',
      index: true,
    },
    Notes: { type: String, default: '' },
    CreatedBy: { type: String, default: '' },
  },
  { timestamps: true }
)

erpSubscriptionSchema.index({ CustomerName: 1, PlanName: 1, StartDate: -1 })

const erpPaymentSchema = new mongoose.Schema(
  {
    SubscriptionId: { type: mongoose.Schema.Types.ObjectId, ref: 'ErpSubscription', default: null, index: true },
    CustomerName: { type: String, required: true, trim: true },
    InstitutionCode: { type: String, default: '', index: true, trim: true },
    Amount: money,
    PaidOn: { type: Date, required: true, index: true },
    Method: {
      type: String,
      enum: ['UPI', 'Bank transfer', 'Cash', 'Cheque', 'Card', 'Other'],
      default: 'UPI',
    },
    ReceiptNo: { type: String, default: '', trim: true },
    Notes: { type: String, default: '' },
    CreatedBy: { type: String, default: '' },
  },
  { timestamps: true }
)

erpPaymentSchema.index({ CustomerName: 1, PaidOn: -1 })

const erpExpenseSchema = new mongoose.Schema(
  {
    Category: {
      type: String,
      enum: [
        'Hosting & cloud',
        'AWS (Storage)',
        'Data storage (MongoDB)',
        'UI Server',
        'Backend Server',
        'Domain',
        'Communication (Meta)',
        'Salaries',
        'Marketing',
        'Office',
        'Software tools',
        'Travel',
        'Legal & compliance',
        'Support',
        'Hardware',
        'Taxes',
        'Other',
      ],
      default: 'Other',
      index: true,
    },
    Title: { type: String, required: true, trim: true },
    Amount: money,
    SpentOn: { type: Date, required: true, index: true },
    Vendor: { type: String, default: '', trim: true },
    PaidByWhom: {
      type: String,
      enum: ['Prashant', 'Ankul'],
      default: 'Prashant',
      index: true,
    },
    PaymentMethod: {
      type: String,
      enum: ['UPI', 'Bank transfer', 'Cash', 'Cheque', 'Card', 'Other'],
      default: 'UPI',
    },
    Notes: { type: String, default: '' },
    CreatedBy: { type: String, default: '' },
  },
  { timestamps: true }
)

erpExpenseSchema.index({ Category: 1, SpentOn: -1 })
erpExpenseSchema.index({ PaidByWhom: 1, SpentOn: -1 })

module.exports = {
  ErpSubscription: mongoose.model('ErpSubscription', erpSubscriptionSchema),
  ErpPayment: mongoose.model('ErpPayment', erpPaymentSchema),
  ErpExpense: mongoose.model('ErpExpense', erpExpenseSchema),
}
