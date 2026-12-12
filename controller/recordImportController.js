const bcrypt = require('bcryptjs')
const classModel = require('../models/classModel')
const sectionModel = require('../models/sectionModel')
const teacherModel = require('../models/teacherModel')
const studentModel = require('../models/studentModel')
const userModel = require('../models/User')
const { getPermissionSet } = require('./permissionAssinment')
const { generateRegistrationNumber } = require('./studentController')

const text = (value) => String(value ?? '').trim()

const formatYmd = (date) => {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

const excelSerialToDate = (serial) => {
  const n = Number(serial)
  if (!Number.isFinite(n) || n < 15000 || n > 80000) return null
  const date = new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400000)
  return Number.isNaN(date.getTime()) ? null : date
}

const dateOnly = (value) => {
  if (!value && value !== 0) return ''
  if (value instanceof Date && !Number.isNaN(value.getTime())) return formatYmd(value)
  if (typeof value === 'number' && Number.isFinite(value)) {
    const fromSerial = excelSerialToDate(value)
    if (fromSerial) return formatYmd(fromSerial)
  }
  const raw = text(value)
  if (!raw) return ''
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10)
  const parts = raw.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/)
  if (parts) return `${parts[3]}-${parts[2].padStart(2, '0')}-${parts[1].padStart(2, '0')}`
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const fromSerial = excelSerialToDate(raw)
    if (fromSerial) return formatYmd(fromSerial)
  }
  const parsed = new Date(raw)
  if (!Number.isNaN(parsed.getTime())) return formatYmd(parsed)
  return ''
}

const normalizeClassLabel = (value) =>
  text(value)
    .toLowerCase()
    .replace(/^class\s+/i, '')
    .replace(/\s+/g, '')

const findClassRecord = (classes, className) => {
  const wanted = normalizeClassLabel(className)
  if (!wanted) return null
  const exact = classes.find((item) => normalizeClassLabel(item.ClassName) === wanted)
  if (exact) return exact
  const byCode = classes.find((item) => {
    const code = normalizeClassLabel(item.ClassCode)
    return code.endsWith(wanted) || code.includes(`-${wanted}-`) || code.includes(`_${wanted}`)
  })
  if (byCode) return byCode
  // "1" should also match "1st" / "1nd" style names without matching "10"
  return (
    classes.find((item) => {
      const name = normalizeClassLabel(item.ClassName)
      return (
        name === `${wanted}st` ||
        name === `${wanted}nd` ||
        name === `${wanted}rd` ||
        name === `${wanted}th` ||
        name === `std${wanted}` ||
        name === `standard${wanted}`
      )
    }) || null
  )
}

const buildImportEmail = ({ email, code, aadhaar, phone, row }) => {
  const given = text(email).toLowerCase()
  if (given.includes('@')) return given
  const token = text(aadhaar) || text(phone) || `row${row || Date.now()}`
  const safeToken = token.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-16) || `r${Date.now()}`
  const safeCode = text(code).toLowerCase().replace(/[^a-z0-9-]/g, '') || 'school'
  return `student.${safeCode}.${safeToken}@imported.local`
}

const normalizeCategory = (value) => {
  const raw = text(value).toUpperCase().replace(/\s+/g, '')
  if (!raw) return ''
  if (raw === 'SC' || raw === 'ST' || raw === 'OBC') return raw
  if (raw === 'GENERAL' || raw === 'GEN' || raw === 'UR' || raw === 'OPEN') return 'General'
  return ''
}

const normalizeGender = (value) => {
  const raw = text(value).toLowerCase()
  if (!raw) return ''
  if (raw.startsWith('m')) return 'Male'
  if (raw.startsWith('f')) return 'Female'
  if (raw.startsWith('o')) return 'Other'
  return ''
}

const importErrorMessage = (error) => {
  if (error?.code === 11000) {
    const key = Object.keys(error.keyPattern || error.keyValue || {})[0] || ''
    return `Database still has a unique rule on ${key || 'one field'}. Restart the API and try again.`
  }
  if (error?.name === 'ValidationError') {
    const first = Object.values(error.errors || {})[0]
    return first?.message || 'Student details are incomplete'
  }
  return error?.message || 'Could not add this student'
}

const rowsOf = (body) => (Array.isArray(body?.rows) ? body.rows : null)

const requireWrite = async (req, key) => {
  const permissions = await getPermissionSet(req)
  return Boolean(permissions?.[key] && String(permissions[key]).split('-').includes('W'))
}

const schoolName = (req) => text(req.user?.InstutionName) || 'School'

const importClasses = async (req, res) => {
  try {
    if (!(await requireWrite(req, 'classes'))) {
      return res.status(403).json({ success: false, code: 403, message: 'You cannot add classes' })
    }
    const rows = rowsOf(req.body)
    if (!rows) return res.status(400).json({ success: false, code: 400, message: 'The Excel sheet has no records' })
    if (rows.length > 500) return res.status(400).json({ success: false, code: 400, message: 'Import up to 500 classes at a time' })

    const code = req.user.InstutionCode
    const year = new Date().getFullYear().toString().slice(-2)
    let created = 0
    let unchanged = 0
    const errors = []

    for (const row of rows) {
      const line = row.row || ''
      const className = text(row.className)
      const session = text(row.session)
      try {
        if (!className || !session) {
          errors.push({ row: line, message: 'Class name and session are required' })
          continue
        }
        const cleanName = className.replace(/\s+/g, '').toLowerCase()
        const classCode = `${code}-${cleanName}-${year}`
        let classRecord = await classModel.findOne({ ClassCode: classCode, InstutionCode: code })
        if (!classRecord) {
          classRecord = await classModel.create({
            ClassCode: classCode,
            InstutionCode: code,
            ClassName: className,
            Session: session,
            Session_Start_Day: dateOnly(row.sessionStart) || undefined,
            Session_End_Day: dateOnly(row.sessionEnd) || undefined,
          })
          created += 1
        } else {
          unchanged += 1
        }

        const sectionNames = text(row.sections).split(/[,;/|]/).map((name) => name.trim()).filter(Boolean)
        for (const sectionName of sectionNames) {
          const sectionCode = `${classRecord.ClassCode}_${sectionName}`
          const existing = await sectionModel.findOne({ SectionCode: sectionCode, InstutionCode: code })
          if (existing) continue
          await sectionModel.create({
            ClassCode: classRecord.ClassCode,
            InstutionCode: code,
            SectionCode: sectionCode,
            SectionName: sectionName,
            NumberOfStudent: 0,
            SessionTeacherName: 'Not assigned',
          })
        }

        const subjectNames = text(row.subjects).split(/[,;/|]/).map((name) => name.trim()).filter(Boolean)
        if (subjectNames.length) {
          const existingSubjects = Array.isArray(classRecord.Subject_List_Teacher_Code)
            ? classRecord.Subject_List_Teacher_Code
            : []
          const known = new Set(existingSubjects.map((item) => text(item.Subject).toLowerCase()))
          const additions = []
          subjectNames.forEach((name) => {
            const key = name.toLowerCase()
            if (known.has(key)) return
            known.add(key)
            additions.push({
              Subject: name,
              Teacher_Code: '',
              Teacher_Name: '',
              Teacher_Id: null,
            })
          })
          if (additions.length) {
            classRecord.Subject_List_Teacher_Code = [...existingSubjects, ...additions]
            await classRecord.save()
          }
        }
      } catch (error) {
        errors.push({ row: line, message: error.code === 11000 ? `${className} already exists` : 'Could not add this class' })
      }
    }

    res.status(200).json({
      success: true,
      code: 200,
      message: `Added ${created} class${created === 1 ? '' : 'es'}`,
      data: { created, unchanged, errors },
    })
  } catch (error) {
    res.status(500).json({ success: false, code: 500, message: 'Could not import classes' })
  }
}

const importTeachers = async (req, res) => {
  try {
    if (!(await requireWrite(req, 'teachers'))) {
      return res.status(403).json({ success: false, code: 403, message: 'You cannot add teachers' })
    }
    const rows = rowsOf(req.body)
    if (!rows) return res.status(400).json({ success: false, code: 400, message: 'The Excel sheet has no records' })
    if (rows.length > 500) return res.status(400).json({ success: false, code: 400, message: 'Import up to 500 teachers at a time' })

    const code = req.user.InstutionCode
    const institutionName = schoolName(req)
    let created = 0
    const errors = []
    const seenEmail = new Set()
    const seenAadhaar = new Set()

    for (const row of rows) {
      const line = row.row || ''
      const firstName = text(row.firstName)
      const lastName = text(row.lastName)
      const email = text(row.email).toLowerCase()
      const phone = text(row.phone)
      const subject = text(row.subject)
      const qualification = text(row.qualification)
      const experience = text(row.experience)
      const address = text(row.address)
      const state = text(row.state)
      const district = text(row.district)
      const aadhaar = text(row.aadhaar)
      const dob = dateOnly(row.dob)
      const joining = dateOnly(row.joiningDate) || new Date().toISOString().slice(0, 10)
      try {
        if (!firstName || !lastName || !email || !phone || !subject || !qualification || !experience || !address || !state || !district || !aadhaar || !dob) {
          errors.push({ row: line, message: 'Fill every column for this teacher, including date of birth' })
          continue
        }
        if (!email.includes('@')) {
          errors.push({ row: line, message: 'Email is not valid' })
          continue
        }
        if (seenEmail.has(email) || seenAadhaar.has(aadhaar)) {
          errors.push({ row: line, message: 'This teacher is repeated in the sheet' })
          continue
        }
        seenEmail.add(email)
        seenAadhaar.add(aadhaar)
        const existing = await teacherModel.findOne({
          InstutionCode: code,
          $or: [{ Email: email }, { Adhar: aadhaar }],
        }).lean()
        if (existing) {
          errors.push({ row: line, message: `${firstName} ${lastName} is already in the school` })
          continue
        }
        const staffCode = await generateStaffCode(code)
        const teacher = await teacherModel.create({
          Staff_Code: staffCode,
          First_Name: firstName,
          Last_Name: lastName,
          Email: email,
          Specialised_Subject: subject,
          Contact_Number: phone,
          Address: address,
          Qualification: qualification,
          joining_Date: joining,
          DOB: dob,
          State: state,
          District: district,
          Experience: experience,
          InstutionCode: code,
          Status: true,
          Adhar: aadhaar,
        })
        try {
          const existingUser = await userModel.findOne({ Email: email })
          if (!existingUser) {
            await userModel.create({
              FirstName: firstName,
              LastName: lastName,
              Email: email,
              Phone: phone,
              UserName: email,
              Password: await bcrypt.hash('Teacher@123', 10),
              UserType: 'Teacher',
              MemberId: staffCode,
              InstutionCode: code,
              InstutionName: institutionName,
              Verified: true,
            })
          }
        } catch (userError) {
          await teacherModel.deleteOne({ _id: teacher._id })
          throw userError
        }
        created += 1
      } catch (error) {
        errors.push({ row: line, message: error.code === 11000 ? 'This email or Aadhaar is already used' : 'Could not add this teacher' })
      }
    }

    res.status(200).json({
      success: true,
      code: 200,
      message: `Added ${created} teacher${created === 1 ? '' : 's'}`,
      data: { created, unchanged: 0, errors },
    })
  } catch (error) {
    res.status(500).json({ success: false, code: 500, message: 'Could not import teachers' })
  }
}

const generateStaffCode = async (instutionCode) => {
  const teachers = await teacherModel.find({ InstutionCode: instutionCode }).select('Staff_Code').lean()
  const maxNumber = teachers.reduce((max, teacher) => {
    const parts = String(teacher.Staff_Code || '').split('_')
    const number = parts[1] ? parseInt(parts[1], 10) : 0
    return Number.isFinite(number) && number > max ? number : max
  }, 0)
  return `${instutionCode}_${String(maxNumber + 1).padStart(3, '0')}`
}

const importStudents = async (req, res) => {
  try {
    if (!(await requireWrite(req, 'students'))) {
      return res.status(403).json({ success: false, code: 403, message: 'You cannot add students' })
    }
    const rows = rowsOf(req.body)
    if (!rows) return res.status(400).json({ success: false, code: 400, message: 'The Excel sheet has no records' })
    if (rows.length > 500) return res.status(400).json({ success: false, code: 400, message: 'Import up to 500 students at a time' })

    const code = text(req.user.InstutionCode)
    if (!code) {
      return res.status(400).json({ success: false, code: 400, message: 'Select a school before importing students' })
    }
    const institutionName = schoolName(req)
    const classes = await classModel.find({ InstutionCode: code }).select('ClassCode ClassName').lean()
    const sections = await sectionModel.find({ InstutionCode: code }).select('SectionCode SectionName ClassCode').lean()
    let created = 0
    const errors = []
    // Keep roll numbers unique inside this import batch even when DB unique indexes are gone.
    const rollCounters = new Map()
    const usedRollNumbers = new Set()

    const nextRegistration = async (classCode, sectionLabel) => {
      const key = `${classCode}::${text(sectionLabel).toLowerCase()}`
      if (!rollCounters.has(key)) {
        const seed = await generateRegistrationNumber(code, classCode, sectionLabel || '')
        rollCounters.set(key, seed)
        return seed
      }
      const previous = rollCounters.get(key)
      const prefix = String(previous).slice(0, -3)
      let sequence = (parseInt(String(previous).slice(-3), 10) || 0) + 1
      let candidate = `${prefix}${String(sequence).padStart(3, '0')}`
      while (usedRollNumbers.has(candidate)) {
        sequence += 1
        candidate = `${prefix}${String(sequence).padStart(3, '0')}`
      }
      // Also skip any roll already present in DB for this school.
      for (let attempt = 0; attempt < 500; attempt += 1) {
        if (usedRollNumbers.has(candidate)) {
          sequence += 1
          candidate = `${prefix}${String(sequence).padStart(3, '0')}`
          continue
        }
        const clash = await studentModel.exists({
          InstutionCode: code,
          Registration_Number: candidate,
        })
        if (!clash) break
        sequence += 1
        candidate = `${prefix}${String(sequence).padStart(3, '0')}`
      }
      rollCounters.set(key, candidate)
      return candidate
    }

    for (const row of rows) {
      const line = row.row || ''
      const firstName = text(row.firstName)
      const lastName = text(row.lastName) || '-'
      const phone = text(row.phone).replace(/\.0$/, '')
      const className = text(row.className)
      const sectionName = text(row.section)
      const dob = dateOnly(row.dob)
      const aadhaar = text(row.aadhaar).replace(/\s+/g, '').replace(/\.0$/, '')
      const state = text(row.state)
      const district = text(row.district)
      const totalDue = text(row.totalDue || row.pendingAmount).replace(/,/g, '')
      const email = buildImportEmail({
        email: row.email,
        code,
        aadhaar,
        phone,
        row: line,
      })
      try {
        if (!firstName || !phone || !className || !dob || !aadhaar || !state || !district) {
          const missing = [
            !firstName && 'first name',
            !phone && 'phone',
            !className && 'class',
            !dob && 'date of birth',
            !aadhaar && 'Aadhaar',
            !state && 'state',
            !district && 'district',
          ].filter(Boolean)
          errors.push({
            row: line,
            message: `Fill ${missing.join(', ')}. Dates can be 2014-05-12 or 12/05/2014.`,
          })
          continue
        }
        if (totalDue && !/^\d+(\.\d{1,2})?$/.test(totalDue)) {
          errors.push({ row: line, message: 'Pending amount must be a number, such as 0 or 1500' })
          continue
        }

        const classRecord = findClassRecord(classes, className)
        if (!classRecord) {
          errors.push({
            row: line,
            message: classes.length
              ? `Class "${className}" is not in the school yet. Import the class first.`
              : `No classes found for this school. Import classes first, then students.`,
          })
          continue
        }
        let section = sections.find(
          (item) =>
            item.ClassCode === classRecord.ClassCode &&
            text(item.SectionName).toLowerCase() === sectionName.toLowerCase()
        )
        if (sectionName && !section) {
          section = await sectionModel.create({
            ClassCode: classRecord.ClassCode,
            InstutionCode: code,
            SectionCode: `${classRecord.ClassCode}_${sectionName}`,
            SectionName: sectionName,
            NumberOfStudent: 0,
            SessionTeacherName: 'Not assigned',
          })
          sections.push(section.toObject ? section.toObject() : section)
        }
        const registration = await nextRegistration(classRecord.ClassCode, section?.SectionName || '')
        usedRollNumbers.add(registration)
        const plainPassword = `${firstName}@${registration}`
        const hashedPassword = await bcrypt.hash(plainPassword, 10)
        const category = normalizeCategory(row.category || row.caste)
        if (text(row.category || row.caste) && !category) {
          errors.push({ row: line, message: 'Category must be SC, ST, OBC, or General' })
          continue
        }
        const gender = normalizeGender(row.gender)
        const studentPayload = {
          First_Name: firstName,
          Last_Name: lastName,
          Email: email,
          Contact_Number: phone,
          Registration_Number: registration,
          Class: classRecord.ClassName,
          Class_Code: classRecord.ClassCode,
          Section: section?.SectionName || '',
          SectionCode: section?.SectionCode || '',
          DOB: dob,
          Gender: gender,
          Category: category,
          Religion: text(row.religion),
          APAAR_Id: text(row.apaarId),
          Adhar: aadhaar,
          State: state,
          District: district,
          Father_Name: text(row.fatherName),
          Mother_Name: text(row.motherName),
          Address: text(row.address),
          OutstandingAmount: totalDue || '0',
          OutstandingAmountManual: Boolean(totalDue && totalDue !== '0'),
          OpeningBalance: totalDue && totalDue !== '0' ? totalDue : undefined,
          UsesTransport: false,
          Status: true,
          InstutionCode: code,
          Password: hashedPassword,
        }

        const student = await studentModel.create(studentPayload)
        try {
          const existingUser = await userModel.findOne({
            InstutionCode: code,
            $or: [{ UserName: registration }, { MemberId: registration }],
          })
          if (existingUser) {
            existingUser.FirstName = firstName
            existingUser.LastName = lastName
            existingUser.Email = email
            existingUser.Phone = phone
            existingUser.UserName = registration
            existingUser.Password = hashedPassword
            existingUser.UserType = 'Student'
            existingUser.MemberId = registration
            existingUser.InstutionName = institutionName
            existingUser.Verified = true
            existingUser.Active = true
            await existingUser.save()
          } else {
            await userModel.create({
              FirstName: firstName,
              LastName: lastName,
              Email: email,
              Phone: phone,
              UserName: registration,
              Password: hashedPassword,
              UserType: 'Student',
              MemberId: registration,
              InstutionCode: code,
              InstutionName: institutionName,
              Verified: true,
            })
          }
        } catch (userError) {
          await studentModel.deleteOne({ _id: student._id })
          throw userError
        }
        created += 1
      } catch (error) {
        console.error('Student import row failed', { row: line, message: error?.message, code: error?.code })
        errors.push({ row: line, message: importErrorMessage(error) })
      }
    }

    res.status(200).json({
      success: true,
      code: 200,
      message: created
        ? `Added ${created} student${created === 1 ? '' : 's'}`
        : `Added 0 students${errors.length ? ` · ${errors.length} row${errors.length === 1 ? '' : 's'} need fixing` : ''}`,
      data: { created, unchanged: 0, errors },
    })
  } catch (error) {
    res.status(500).json({ success: false, code: 500, message: error?.message || 'Could not import students' })
  }
}

module.exports = { importClasses, importTeachers, importStudents }
