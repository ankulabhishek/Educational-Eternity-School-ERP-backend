const mongoose = require('mongoose')

const schoolGroupSchema = new mongoose.Schema(
  {
    GroupName: {
      type: String,
      required: true,
      trim: true,
    },
    GroupCode: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    Note: {
      type: String,
      default: '',
    },
    InstutionCodes: {
      type: [String],
      default: [],
    },
    Status: {
      type: Boolean,
      default: true,
    },
    CreatedByUserId: {
      type: String,
      default: '',
    },
  },
  { timestamps: true }
)

module.exports = mongoose.model('SchoolGroup', schoolGroupSchema)
