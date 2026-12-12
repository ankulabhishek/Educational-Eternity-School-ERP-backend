const mongoose = require('mongoose')

const whatsappLogSchema = new mongoose.Schema(
  {
    InstutionCode: { type: String, index: true, required: true },
    Kind: { type: String, index: true, required: true },
    RecipientName: { type: String, default: '' },
    To: { type: String, default: '' },
    Template: { type: String, default: '' },
    Success: { type: Boolean, default: false, index: true },
    Error: { type: String, default: '' },
    Meta: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
)

whatsappLogSchema.index({ InstutionCode: 1, Kind: 1, createdAt: -1 })

module.exports = mongoose.model('WhatsAppLog', whatsappLogSchema)
