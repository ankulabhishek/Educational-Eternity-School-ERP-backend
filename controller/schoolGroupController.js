const bcrypt = require('bcryptjs')
const SchoolGroup = require('../models/schoolGroupModel')
const Instution = require('../models/InstutionModel')
const User = require('../models/User')
const { isSuperAdmin } = require('../utils/schoolGroupAccess')

const denyUnlessSuperAdmin = (req, res) => {
  if (!isSuperAdmin(req.user)) {
    res.status(403).json({ success: false, message: 'Only Super Admin can manage school groups' })
    return true
  }
  return false
}

const nextGroupCode = async () => {
  const stamp = Date.now().toString(36).toUpperCase()
  return `GRP-${stamp}`
}

const publicGroup = (row, schools = [], admins = []) => ({
  id: row._id,
  groupName: row.GroupName,
  groupCode: row.GroupCode,
  note: row.Note || '',
  status: row.Status !== false,
  institutionCodes: row.InstutionCodes || [],
  schools: schools.map((school) => ({
    code: school.Instution_Id,
    name: school.Instution_Name || school.Instution_Id,
    status: school.Status === true,
    district: school.District || '',
    state: school.State || '',
  })),
  admins: admins.map((person) => ({
    id: person._id,
    firstName: person.FirstName,
    lastName: person.LastName,
    name: `${person.FirstName || ''} ${person.LastName || ''}`.trim(),
    email: person.Email,
    userName: person.UserName,
    phone: person.Phone,
    memberId: person.MemberId,
    active: person.Active !== false,
  })),
  createdAt: row.createdAt,
})

const schoolsForCodes = async (codes) => {
  if (!codes.length) return []
  return Instution.find({ Instution_Id: { $in: codes } })
    .select('Instution_Id Instution_Name Status District State')
    .lean()
}

const adminsForCode = async (groupCode) =>
  User.find({ UserType: 'Management', SchoolGroupCode: groupCode })
    .select('FirstName LastName Email UserName Phone MemberId Active')
    .lean()

const enrich = async (row) => {
  const codes = (row.InstutionCodes || []).map((code) => String(code).trim()).filter(Boolean)
  const [schools, admins] = await Promise.all([schoolsForCodes(codes), adminsForCode(row.GroupCode)])
  return publicGroup(row, schools, admins)
}

const index = async (req, res) => {
  try {
    if (denyUnlessSuperAdmin(req, res)) return
    const rows = await SchoolGroup.find().sort({ GroupName: 1 }).lean()
    const data = []
    for (const row of rows) data.push(await enrich(row))
    return res.json({ success: true, data })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load school groups' })
  }
}

const show = async (req, res) => {
  try {
    if (denyUnlessSuperAdmin(req, res)) return
    const row = await SchoolGroup.findById(req.params.id).lean()
    if (!row) return res.status(404).json({ success: false, message: 'School group not found' })
    return res.json({ success: true, data: await enrich(row) })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load this school group' })
  }
}

const save = async (req, res) => {
  try {
    if (denyUnlessSuperAdmin(req, res)) return
    const groupName = String(req.body.groupName || req.body.GroupName || '').trim()
    if (groupName.length < 3) {
      return res.status(400).json({ success: false, message: 'Give the group a name of at least 3 characters' })
    }
    const requestedCodes = Array.isArray(req.body.institutionCodes || req.body.InstutionCodes)
      ? (req.body.institutionCodes || req.body.InstutionCodes)
      : []
    const codes = [...new Set(requestedCodes.map((code) => String(code || '').trim()).filter(Boolean))]
    if (codes.length) {
      const found = await Instution.find({ Instution_Id: { $in: codes } }).select('Instution_Id').lean()
      if (found.length !== codes.length) {
        return res.status(400).json({ success: false, message: 'One or more schools in this group were not found' })
      }
    }
    const note = String(req.body.note || req.body.Note || '').trim()
    const id = String(req.params.id || '').trim()
    let row
    if (id) {
      row = await SchoolGroup.findByIdAndUpdate(
        id,
        {
          $set: {
            GroupName: groupName,
            Note: note,
            InstutionCodes: codes,
            Status: req.body.status !== false && req.body.Status !== false,
          },
        },
        { new: true }
      ).lean()
      if (!row) return res.status(404).json({ success: false, message: 'School group not found' })
      await User.updateMany(
        { UserType: 'Management', SchoolGroupCode: row.GroupCode },
        { $set: { InstutionName: groupName } }
      )
    } else {
      row = await SchoolGroup.create({
        GroupName: groupName,
        GroupCode: await nextGroupCode(),
        Note: note,
        InstutionCodes: codes,
        Status: true,
        CreatedByUserId: String(req.user?.userId || ''),
      })
      row = row.toObject()
    }
    return res.json({
      success: true,
      message: id ? 'School group updated' : 'School group created',
      data: await enrich(row),
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not save the school group' })
  }
}

const remove = async (req, res) => {
  try {
    if (denyUnlessSuperAdmin(req, res)) return
    const row = await SchoolGroup.findById(req.params.id).lean()
    if (!row) return res.status(404).json({ success: false, message: 'School group not found' })
    await User.updateMany(
      { UserType: 'Management', SchoolGroupCode: row.GroupCode },
      { $set: { SchoolGroupCode: '', InstutionName: 'Management' } }
    )
    await SchoolGroup.deleteOne({ _id: row._id })
    return res.json({ success: true, message: 'School group removed' })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not remove the school group' })
  }
}

const publicManagementUser = (person, groupByCode = new Map()) => {
  const groupCode = String(person.SchoolGroupCode || '').trim()
  const group = groupByCode.get(groupCode)
  return {
    id: person._id,
    firstName: person.FirstName,
    lastName: person.LastName,
    name: `${person.FirstName || ''} ${person.LastName || ''}`.trim(),
    email: person.Email,
    userName: person.UserName,
    phone: person.Phone,
    memberId: person.MemberId,
    active: person.Active !== false,
    groupCode,
    groupName: group?.GroupName || '',
  }
}

const groupMap = async () => {
  const rows = await SchoolGroup.find().select('GroupCode GroupName').lean()
  return new Map(rows.map((row) => [String(row.GroupCode), row]))
}

const listManagement = async (req, res) => {
  try {
    if (denyUnlessSuperAdmin(req, res)) return
    const [people, groups] = await Promise.all([
      User.find({ UserType: 'Management', Active: { $ne: false } })
        .select('FirstName LastName Email UserName Phone MemberId Active SchoolGroupCode')
        .sort({ FirstName: 1 })
        .lean(),
      groupMap(),
    ])
    return res.json({ success: true, data: people.map((person) => publicManagementUser(person, groups)) })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load Management users' })
  }
}

const createManagement = async (req, res) => {
  try {
    if (denyUnlessSuperAdmin(req, res)) return
    const FirstName = String(req.body.firstName || req.body.FirstName || '').trim()
    const LastName = String(req.body.lastName || req.body.LastName || '').trim()
    const Email = String(req.body.email || req.body.Email || '').trim().toLowerCase()
    const UserName = String(req.body.userName || req.body.UserName || '').trim()
    const Phone = String(req.body.phone || req.body.Phone || '').trim()
    const Password = String(req.body.password || req.body.Password || '')
    if (!FirstName || !LastName || !Email || !UserName || !Phone || Password.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'First name, last name, email, username, phone, and a password of at least 6 characters are required',
      })
    }
    const clash = await User.findOne({
      $or: [{ Email }, { UserName }, { Phone }],
    }).lean()
    if (clash) {
      return res.status(400).json({ success: false, message: 'A user with this email, username, or phone already exists' })
    }
    const hashed = await bcrypt.hash(Password, 10)
    const memberId = `MG-${UserName.replace(/[^a-zA-Z0-9]/g, '').slice(0, 24) || Date.now()}`
    const person = await User.create({
      FirstName,
      LastName,
      Email,
      Phone,
      UserName,
      Password: hashed,
      UserType: 'Management',
      InstutionCode: 'SYSTEM',
      InstutionName: 'Management',
      SchoolGroupCode: '',
      MemberId: memberId,
      PermissionSet: 'group-read',
      Verified: true,
      Active: true,
    })
    return res.json({
      success: true,
      message: 'Management user created. Assign them to a group from Open group.',
      data: publicManagementUser(person.toObject(), await groupMap()),
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not create the Management user' })
  }
}

const removeManagement = async (req, res) => {
  try {
    if (denyUnlessSuperAdmin(req, res)) return
    const person = await User.findOne({ _id: req.params.userId, UserType: 'Management' })
    if (!person) return res.status(404).json({ success: false, message: 'Management user not found' })
    person.Active = false
    person.SchoolGroupCode = ''
    await person.save()
    return res.json({ success: true, message: 'Management user removed' })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not remove this Management user' })
  }
}

const assignUser = async (req, res) => {
  try {
    if (denyUnlessSuperAdmin(req, res)) return
    const row = await SchoolGroup.findById(req.params.id).lean()
    if (!row) return res.status(404).json({ success: false, message: 'School group not found' })
    const person = await User.findOne({ _id: req.params.userId, UserType: 'Management', Active: { $ne: false } })
    if (!person) return res.status(404).json({ success: false, message: 'Management user not found' })
    person.SchoolGroupCode = row.GroupCode
    person.InstutionName = row.GroupName
    await person.save()
    return res.json({
      success: true,
      message: `${person.FirstName || 'User'} is now assigned to ${row.GroupName}`,
      data: await enrich(row),
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not assign this user' })
  }
}

const unassignUser = async (req, res) => {
  try {
    if (denyUnlessSuperAdmin(req, res)) return
    const row = await SchoolGroup.findById(req.params.id).lean()
    if (!row) return res.status(404).json({ success: false, message: 'School group not found' })
    const person = await User.findOne({
      _id: req.params.userId,
      UserType: 'Management',
      SchoolGroupCode: row.GroupCode,
    })
    if (!person) return res.status(404).json({ success: false, message: 'This user is not assigned to this group' })
    person.SchoolGroupCode = ''
    person.InstutionName = 'Management'
    await person.save()
    return res.json({
      success: true,
      message: 'User removed from this group',
      data: await enrich(row),
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not unassign this user' })
  }
}

module.exports = {
  index,
  show,
  save,
  remove,
  listManagement,
  createManagement,
  removeManagement,
  assignUser,
  unassignUser,
}
