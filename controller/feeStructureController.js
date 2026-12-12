const mongoose = require('mongoose')
const { response } = require('express')
const feeStructureModel = require('../models/feeStructureModel')
const ClassModel = require('../models/classModel')
const {
  STANDARD_FEE_HEADS,
  normalizeFrequency,
  sumHeadsByFrequency,
  buildHeadsFromStructure,
} = require('../utils/feeHeads')
const { serializeOtherFeeSubtypes } = require('../utils/otherFeeSubtypes')

const buildFrequencyPayload = (body, existing = {}) => {
  const payload = {}
  STANDARD_FEE_HEADS.forEach((head) => {
    const freqField = `${head.key}Frequency`
    const raw = body[freqField] !== undefined ? body[freqField] : existing[freqField]
    payload[freqField] = normalizeFrequency(raw, head.defaultFrequency)
  })
  return payload
}

const readStandardAmount = (body, key, fallback = 0) =>
  Number(body[key] !== undefined ? body[key] : fallback) || 0

const resolveOtherFeeJson = (body, existing = null) => {
  if (Array.isArray(body.OtherFeeSubtypes)) {
    return serializeOtherFeeSubtypes(body.OtherFeeSubtypes)
  }
  if (body.OtherFee !== undefined && body.OtherFee !== null && body.OtherFee !== '') {
    const raw = String(body.OtherFee).trim()
    if (raw.startsWith('[') || raw.startsWith('{')) return raw
    return serializeOtherFeeSubtypes([
      {
        name: 'Other Fee',
        amount: Number(body.OtherFee) || 0,
        frequency: body.OtherFeeFrequency || existing?.OtherFeeFrequency || 'monthly',
        key: 'OtherFee',
      },
    ])
  }
  return existing?.OtherFee || '[]'
}

const buildStructurePayload = (body, existing = null) => {
  const tution = readStandardAmount(body, 'TutionFee', existing?.TutionFee ?? 0)
  const library = readStandardAmount(body, 'LibraryFee', existing?.LibraryFee ?? 0)
  const activity = readStandardAmount(body, 'ActivityFee', existing?.ActivityFee ?? 0)
  const exam = readStandardAmount(body, 'ExamFee', existing?.ExamFee ?? 0)
  const uniform = readStandardAmount(body, 'UniformFee', existing?.UniformFee ?? 0)
  const prospectus = readStandardAmount(body, 'ProspectusFee', existing?.ProspectusFee ?? 0)
  const admission = readStandardAmount(body, 'AdmissionFee', existing?.AdmissionFee ?? 0)
  const otherFeeJson = resolveOtherFeeJson(body, existing)
  const frequencyPayload = buildFrequencyPayload(body, existing || {})

  const structureForTotals = {
    TutionFee: tution.toString(),
    LibraryFee: library.toString(),
    ActivityFee: activity.toString(),
    ExamFee: exam.toString(),
    UniformFee: uniform.toString(),
    ProspectusFee: prospectus.toString(),
    AdmissionFee: admission.toString(),
    TransportFee: '0',
    OtherFee: otherFeeJson,
    ...frequencyPayload,
  }

  const monthlyTotal = sumHeadsByFrequency(structureForTotals, 'monthly')
  const yearlyTotal = sumHeadsByFrequency(structureForTotals, 'yearly')
  const totalfee = buildHeadsFromStructure(structureForTotals).reduce((sum, head) => sum + head.amount, 0)

  return {
    Class: body.Class ?? existing?.Class,
    Section: body.Section !== undefined ? body.Section || '' : existing?.Section || '',
    TutionFee: tution.toString(),
    LibraryFee: library.toString(),
    ActivityFee: activity.toString(),
    ExamFee: exam.toString(),
    UniformFee: uniform.toString(),
    ProspectusFee: prospectus.toString(),
    AdmissionFee: admission.toString(),
    TransportFee: '0',
    OtherFee: otherFeeJson,
    Total: totalfee.toString(),
    MonthlyTotal: monthlyTotal.toString(),
    YearlyTotal: yearlyTotal.toString(),
    ...frequencyPayload,
  }
}

let feeIndexesReady = false

const ensureFeeStructureIndexes = async () => {
  if (feeIndexesReady) return
  const indexes = await feeStructureModel.collection.indexes()
  const legacyNames = [
    'Class_1',
    'InstutionId_1_Class_1_Section_1',
    'InstutionId_1_ClassId_1_Section_1',
    'InstutionId_1_ClassCode_1_Section_1',
  ]
  for (const name of legacyNames) {
    const index = indexes.find((item) => item.name === name && item.unique)
    if (!index) continue
    await feeStructureModel.collection.dropIndex(name)
  }
  feeIndexesReady = true
}

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const resolveSchoolClass = async (instutionCode, body = {}, existing = null) => {
  const school = String(instutionCode || '').trim()
  const classCode = String(body.ClassCode || existing?.ClassCode || '').trim()
  const className = String(body.Class || existing?.Class || '').trim()
  if (classCode) {
    const byCode = await ClassModel.findOne({
      InstutionCode: school,
      ClassCode: classCode,
    }).lean()
    if (byCode) return byCode
  }
  if (!className && !classCode) return null
  const name = className || classCode
  return ClassModel.findOne({
    InstutionCode: school,
    ClassName: new RegExp(`^${escapeRegex(name)}$`, 'i'),
  }).lean()
}

const store = async (req, res) => {
  try {
    await ensureFeeStructureIndexes()
    const instutionCode = req.user.InstutionCode
    const schoolClass = await resolveSchoolClass(instutionCode, req.body)
    const payload = buildStructurePayload({
      ...req.body,
      Class: schoolClass?.ClassName || req.body.Class,
    })
    const { refreshClassOutstanding } = require('../utils/refreshStudentOutstanding')
    const feeStructure = await feeStructureModel.create({
      InstutionId: instutionCode,
      ClassCode: schoolClass?.ClassCode || req.body.ClassCode || '',
      ClassId: schoolClass?._id,
      ...payload,
    })
    await refreshClassOutstanding(instutionCode, payload.Class, payload.Section)
    res.status(201).json({
      success: true,
      message: 'Fee structure saved successfully!',
      code: 201,
      data: feeStructure,
    })
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
      code: 500,
    })
  }
}

const show = async (req, res, next) => {
  try {
    const filter = {
      InstutionId: req.user.InstutionCode,
    }
    if (req.query.Class) {
      filter.Class = req.query.Class
    }
    if (req.query.Section) {
      filter.Section = req.query.Section
    }

    const feeStructureRecord = await feeStructureModel.find(filter)

    res.status(200).json({
      success: true,
      message: 'Fee structure fetched successfully!',
      code: 200,
      data: feeStructureRecord,
    })
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
      code: 500,
    })
  }
}

const update = async (req, res) => {
  try {
    const id = req.body._id || req.body.feeStructureId
    if (!id) {
      return res.status(400).json({
        success: false,
        code: 400,
        message: 'Fee structure id (_id) is required',
      })
    }

    const existing = await feeStructureModel.findById(id)
    if (!existing || existing.InstutionId !== req.user.InstutionCode) {
      return res.status(404).json({
        success: false,
        code: 404,
        message: 'Fee structure not found',
      })
    }

    await ensureFeeStructureIndexes()
    const schoolClass = await resolveSchoolClass(req.user.InstutionCode, req.body, existing)
    const payload = buildStructurePayload(
      { ...req.body, Class: schoolClass?.ClassName || req.body.Class || existing.Class },
      existing
    )
    payload.ClassCode = schoolClass?.ClassCode || req.body.ClassCode || existing.ClassCode || ''
    if (schoolClass?._id) payload.ClassId = schoolClass._id

    const { refreshClassOutstanding } = require('../utils/refreshStudentOutstanding')
    await refreshClassOutstanding(req.user.InstutionCode, existing.Class, existing.Section)
    const updated = await feeStructureModel.findByIdAndUpdate(
      id,
      { $set: payload },
      { new: true }
    )

    await refreshClassOutstanding(
      req.user.InstutionCode,
      updated.Class || existing.Class,
      updated.Section || ''
    )
    res.status(200).json({
      success: true,
      message: 'Fee structure updated successfully!',
      code: 200,
      data: updated,
    })
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
      code: 500,
    })
  }
}

const remove = async (req, res) => {
  try {
    const role = String(req.user?.UserType || '').trim().toLowerCase().replace(/\s+/g, '')
    if (role !== 'superadmin') {
      return res.status(403).json({ success: false, message: 'Only a super admin can delete a fee structure' })
    }
    const id = String(req.body?._id || '').trim()
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Fee structure is missing' })
    }
    const existing = await feeStructureModel.findById(id)
    if (!existing || existing.InstutionId !== req.user.InstutionCode) {
      return res.status(404).json({ success: false, message: 'Fee structure not found for this school' })
    }
    await existing.deleteOne()
    return res.status(200).json({ success: true, message: 'Fee structure deleted' })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not delete the fee structure' })
  }
}

module.exports = {
  store,
  show,
  update,
  remove,
}
