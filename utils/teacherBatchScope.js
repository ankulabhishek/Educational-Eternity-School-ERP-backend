const mongoose = require('mongoose')
const Teacher = require('../models/teacherModel')
const ClassModel = require('../models/classModel')
const Section = require('../models/sectionModel')
const Student = require('../models/studentModel')
const Timetable = require('../models/timetableModel')
const ClassSchedule = require('../models/classScheduleNewModel')

const PLACEHOLDERS = new Set(['not assigned', 'n/a', 'na', 'none', '-', 'unassigned', 'null', 'undefined'])

const norm = (value) => String(value || '').trim()
const same = (a, b) => Boolean(norm(a)) && Boolean(norm(b)) && norm(a).toLowerCase() === norm(b).toLowerCase()
const isPlaceholder = (value) => PLACEHOLDERS.has(norm(value).toLowerCase())

const isTeacherMarksUser = (user) => {
  const value = String(user?.UserType || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
  return value === 'mentor' || value === 'teacher'
}

const deniedMessage =
  'You can enter exam, assignment, or unit-test marks only for a class and section assigned to you.'

const codesMatch = (profile, teacherCode, teacherId) => {
  const code = norm(teacherCode)
  const id = String(teacherId || '')
  if (code && profile.staffCode && same(code, profile.staffCode)) return true
  if (code && profile.memberId && same(code, profile.memberId)) return true
  if (id && profile.teacherId && id === profile.teacherId) return true
  return false
}

const classTeacherMatches = (profile, schoolClass) =>
  codesMatch(profile, schoolClass.ClassTeacher_Code, schoolClass.ClassTeacher_Id)

const sessionTeacherMatches = (profile, sessionName) => {
  if (!norm(sessionName) || isPlaceholder(sessionName) || !profile.name) return false
  return same(sessionName, profile.name)
}

const loadTeacherProfile = async (user) => {
  const memberId = norm(user?.MemberId || user?.MemberCode)
  const email = norm(user?.Email)
  const instutionCode = norm(user?.InstutionCode)
  const or = []
  if (memberId) or.push({ Staff_Code: memberId })
  if (email) or.push({ Email: email })
  const teacher = or.length
    ? await Teacher.findOne({ InstutionCode: instutionCode, $or: or }).lean()
    : null
  const first = teacher?.First_Name || user?.FirstName || ''
  const last = teacher?.Last_Name || user?.LastName || ''
  return {
    memberId,
    teacherId: teacher?._id ? String(teacher._id) : '',
    staffCode: norm(teacher?.Staff_Code) || memberId,
    name: `${first} ${last}`.trim(),
  }
}

const ensureClass = (map, schoolClass) => {
  const code = norm(schoolClass.ClassCode)
  if (!code) return null
  if (!map.has(code)) {
    map.set(code, {
      classCode: code,
      className: schoolClass.ClassName || code,
      allSections: false,
      allSubjects: false,
      sections: new Set(),
      subjects: new Set(),
    })
  }
  return map.get(code)
}

const addClassSubjects = (row, schoolClass) => {
  const entries = Array.isArray(schoolClass.Subject_List_Teacher_Code)
    ? schoolClass.Subject_List_Teacher_Code
    : []
  entries.forEach((entry) => {
    if (entry?.Subject) row.subjects.add(entry.Subject)
  })
}

const loadTeacherBatchScope = async (user) => {
  const instutionCode = norm(user?.InstutionCode)
  if (!instutionCode) {
    return { classes: [], byCode: new Map() }
  }
  const profile = await loadTeacherProfile(user)
  if (!profile.staffCode && !profile.memberId && !profile.teacherId) {
    return { classes: [], byCode: new Map(), profile }
  }

  const teacherMatch = [
    profile.staffCode ? { Teacher_Code: profile.staffCode } : null,
    profile.memberId && profile.memberId !== profile.staffCode ? { Teacher_Code: profile.memberId } : null,
    profile.teacherId && mongoose.Types.ObjectId.isValid(profile.teacherId)
      ? { Teacher_Id: profile.teacherId }
      : null,
  ].filter(Boolean)

  const [classes, sections, timetable, schedules] = await Promise.all([
    ClassModel.find({ InstutionCode: instutionCode }).lean(),
    Section.find({ InstutionCode: instutionCode }).lean(),
    teacherMatch.length
      ? Timetable.find({ InstutionCode: instutionCode, $or: teacherMatch }).lean()
      : Promise.resolve([]),
    teacherMatch.length
      ? ClassSchedule.find({ InstutionCode: instutionCode, $or: teacherMatch }).lean()
      : Promise.resolve([]),
  ])

  const classByCode = new Map(classes.map((row) => [norm(row.ClassCode), row]))
  const sectionsByClass = new Map()
  sections.forEach((section) => {
    const classCode = norm(section.ClassCode)
    if (!sectionsByClass.has(classCode)) sectionsByClass.set(classCode, [])
    sectionsByClass.get(classCode).push(section)
  })

  const map = new Map()

  classes.forEach((schoolClass) => {
    if (!classTeacherMatches(profile, schoolClass)) return
    const row = ensureClass(map, schoolClass)
    if (!row) return
    row.allSections = true
    row.allSubjects = true
    addClassSubjects(row, schoolClass)
  })

  sections.forEach((section) => {
    if (!sessionTeacherMatches(profile, section.SessionTeacherName)) return
    const schoolClass = classByCode.get(norm(section.ClassCode))
    if (!schoolClass) return
    const row = ensureClass(map, schoolClass)
    if (!row) return
    row.sections.add(norm(section.SectionCode))
    row.allSubjects = true
    addClassSubjects(row, schoolClass)
  })

  classes.forEach((schoolClass) => {
    const entries = Array.isArray(schoolClass.Subject_List_Teacher_Code)
      ? schoolClass.Subject_List_Teacher_Code
      : []
    const taught = entries.filter((entry) => entry?.Subject && codesMatch(profile, entry.Teacher_Code, entry.Teacher_Id))
    if (!taught.length) return
    const row = ensureClass(map, schoolClass)
    if (!row) return
    taught.forEach((entry) => row.subjects.add(entry.Subject))
  })

  const periodRows = [...(timetable || []), ...(schedules || [])]
  periodRows.forEach((period) => {
    if (!codesMatch(profile, period.Teacher_Code, period.Teacher_Id)) return
    const schoolClass = classByCode.get(norm(period.ClassCode))
    if (!schoolClass) return
    const row = ensureClass(map, schoolClass)
    if (!row) return
    if (period.Subject) row.subjects.add(period.Subject)
    if (norm(period.SectionCode)) row.sections.add(norm(period.SectionCode))
  })

  const used = new Map()
  map.forEach((row, code) => {
    const hasBatch = row.allSections || row.sections.size > 0
    const hasWork = hasBatch && (row.allSubjects || row.subjects.size > 0)
    if (!hasWork) {
      const classSections = sectionsByClass.get(code) || []
      if (!row.allSections && !row.sections.size && row.subjects.size && classSections.length) {
        classSections.forEach((section) => row.sections.add(norm(section.SectionCode)))
      }
    }
    const ready =
      (row.allSections || row.sections.size > 0) && (row.allSubjects || row.subjects.size > 0)
    if (!ready) return
    used.set(code, row)
  })

  const serialized = []
  used.forEach((row) => {
    const classSections = sectionsByClass.get(row.classCode) || []
    const allowedSections = row.allSections
      ? classSections
      : classSections.filter((section) => row.sections.has(norm(section.SectionCode)))
    if (!allowedSections.length && !row.allSections) return
    serialized.push({
      ClassCode: row.classCode,
      ClassName: row.className,
      allSections: row.allSections,
      allSubjects: row.allSubjects,
      subjects: [...row.subjects],
      sections: allowedSections.map((section) => ({
        SectionCode: section.SectionCode,
        SectionName: section.SectionName,
      })),
    })
  })

  serialized.sort((a, b) => String(a.ClassName).localeCompare(String(b.ClassName)))
  return { classes: serialized, byCode: used, profile }
}

const rowFor = (scope, classCode, className) => {
  if (!scope?.byCode) return null
  if (norm(classCode) && scope.byCode.has(norm(classCode))) return scope.byCode.get(norm(classCode))
  if (!norm(className)) return null
  for (const row of scope.byCode.values()) {
    if (same(row.className, className) || same(row.classCode, className)) return row
  }
  return null
}

const teacherCanAccessMarks = (
  scope,
  { classCode, className, sectionCode, subject, allowAnyAssignedSection } = {}
) => {
  const row = rowFor(scope, classCode, className)
  if (!row) return false
  if (!row.allSections) {
    if (norm(sectionCode)) {
      if (!row.sections.has(norm(sectionCode))) return false
    } else if (!allowAnyAssignedSection || !row.sections.size) {
      return false
    }
  }
  if (!row.allSubjects) {
    const wanted = norm(subject)
    if (!wanted) return false
    if (![...row.subjects].some((name) => same(name, wanted))) return false
  }
  return true
}

const requireTeacherBatchAccess = async (user, payload = {}) => {
  if (!isTeacherMarksUser(user)) return null
  const scope = await loadTeacherBatchScope(user)
  if (!scope.classes.length || !teacherCanAccessMarks(scope, payload)) {
    return deniedMessage
  }
  return null
}

const studentsBelongToBatch = async (user, { classCode, className, sectionCode, sectionName, studentIds }) => {
  const ids = [...new Set((studentIds || []).map((id) => norm(id)).filter(Boolean))]
  if (!ids.length) return { ok: false, allowed: [] }
  const students = await Student.find({
    InstutionCode: user.InstutionCode,
    Registration_Number: { $in: ids },
  })
    .select('Registration_Number Class Class_Code Section SectionCode')
    .lean()
  const found = new Map(students.map((row) => [norm(row.Registration_Number), row]))
  const allowed = []
  for (const id of ids) {
    const student = found.get(id)
    if (!student) return { ok: false, allowed }
    const classOk =
      (classCode && same(student.Class_Code, classCode)) ||
      (className && same(student.Class, className))
    if (!classOk) return { ok: false, allowed }
    if (norm(sectionCode) || norm(sectionName)) {
      const sectionOk =
        (sectionCode && same(student.SectionCode, sectionCode)) ||
        (sectionName && same(student.Section, sectionName))
      if (!sectionOk) return { ok: false, allowed }
    }
    allowed.push(id)
  }
  return { ok: true, allowed }
}

module.exports = {
  isTeacherMarksUser,
  loadTeacherBatchScope,
  teacherCanAccessMarks,
  requireTeacherBatchAccess,
  studentsBelongToBatch,
  deniedMessage,
}
