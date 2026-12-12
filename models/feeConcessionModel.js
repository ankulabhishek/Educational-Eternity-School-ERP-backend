const mongoose = require('mongoose')

const headRuleSchema = new mongoose.Schema(
  {
    FeeKey: { type: String, required: true },
    Mode: { type: String, enum: ['percent', 'amount'], required: true },
    Value: { type: Number, required: true, min: 0 },
  },
  { _id: false }
)

const feeConcessionSchema = new mongoose.Schema(
  {
    InstutionCode: { type: String, required: true, index: true },
    Registration_Number: { type: String, required: true, index: true },
    StudentName: { type: String, default: '' },
    Class: { type: String, default: '' },
    Section: { type: String, default: '' },
    Heads: { type: [headRuleSchema], default: [] },
    TotalMode: { type: String, enum: ['none', 'percent', 'amount'], default: 'none' },
    TotalValue: { type: Number, default: 0, min: 0 },
    Note: { type: String, default: '' },
    Active: { type: Boolean, default: true },
  },
  { timestamps: true }
)

feeConcessionSchema.index({ InstutionCode: 1, Registration_Number: 1 }, { unique: true })

module.exports = mongoose.model('FeeConcession', feeConcessionSchema)
