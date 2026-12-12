const mongoose = require('mongoose')
const Schema = mongoose.Schema

/**
 * Daily additional / extra class scheduled for a teacher.
 * Persisted for upcoming + history. Teachers are notified ~10 min before start.
 */
const extraClassSchema = new Schema(
  {
    InstutionCode: {
      type: String,
      required: true,
      index: true,
    },
    ClassDate: {
      type: Date,
      required: true,
      index: true,
    },
    /** YYYY-MM-DD in Asia/Kolkata for reminder matching */
    DateKey: {
      type: String,
      required: true,
      index: true,
    },
    StartTime: {
      type: String,
      required: true,
    },
    EndTime: {
      type: String,
      default: '',
    },
    Teacher_Code: {
      type: String,
      required: true,
      index: true,
    },
    Teacher_Name: {
      type: String,
      default: '',
    },
    Teacher_Id: {
      type: Schema.Types.ObjectId,
      ref: 'Teacher',
      default: null,
    },
    ClassCode: {
      type: String,
      default: '',
      index: true,
    },
    ClassName: {
      type: String,
      default: '',
    },
    SectionCode: {
      type: String,
      default: '',
    },
    SectionName: {
      type: String,
      default: '',
    },
    Subject: {
      type: String,
      required: true,
    },
    Room: {
      type: String,
      default: '',
    },
    Notes: {
      type: String,
      default: '',
    },
    Status: {
      type: String,
      enum: ['Scheduled', 'Cancelled', 'Completed'],
      default: 'Scheduled',
      index: true,
    },
    CreatedBy: {
      type: String,
      default: '',
    },
    CreatedByName: {
      type: String,
      default: '',
    },
    UpdatedBy: {
      type: String,
      default: '',
    },
  },
  { timestamps: true }
)

extraClassSchema.index({ InstutionCode: 1, DateKey: 1, StartTime: 1 })
extraClassSchema.index({ InstutionCode: 1, Teacher_Code: 1, ClassDate: -1 })
extraClassSchema.index({ InstutionCode: 1, Status: 1, ClassDate: -1 })

const ExtraClass = mongoose.model('ExtraClass', extraClassSchema)

module.exports = ExtraClass
