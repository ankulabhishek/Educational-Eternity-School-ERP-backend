/**
 * Notify assigned teachers 5 minutes before a timetable class starts (in-app announcement).
 * Runs every minute in Asia/Kolkata. Dedupes via ReminderKey.
 */
const cron = require('node-cron')
const Timetable = require('../models/timetableModel')
const ClassSchedule = require('../models/classScheduleNewModel')
const Teacher = require('../models/teacherModel')
const announcementModel = require('../models/announcementModel')
const { logger } = require('../utils/logger')

const TZ = 'Asia/Kolkata'

const pad2 = (n) => String(n).padStart(2, '0')

const nowInTz = () => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date())
  const get = (type) => parts.find((p) => p.type === type)?.value || ''
  const hour = Number(get('hour') === '24' ? '0' : get('hour'))
  const minute = Number(get('minute'))
  return {
    dayName: get('weekday'),
    dateKey: `${get('year')}-${get('month')}-${get('day')}`,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
    timeLabel: `${pad2(hour)}:${pad2(minute)}`,
  }
}

const parseTimeToMinutes = (raw) => {
  const text = String(raw || '').trim()
  if (!text) return null
  const ampm = text.match(/^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/)
  if (ampm) {
    let h = Number(ampm[1])
    const m = Number(ampm[2])
    const mer = ampm[3].toUpperCase()
    if (mer === 'PM' && h < 12) h += 12
    if (mer === 'AM' && h === 12) h = 0
    if (h > 23 || m > 59) return null
    return h * 60 + m
  }
  const match = text.match(/^(\d{1,2}):(\d{2})/)
  if (!match) return null
  const h = Number(match[1])
  const m = Number(match[2])
  if (h > 23 || m > 59) return null
  return h * 60 + m
}

const formatMinutes = (total) => {
  const h = Math.floor(total / 60) % 24
  const m = total % 60
  return `${pad2(h)}:${pad2(m)}`
}

const resolveTeacherMemberId = async (row, cache) => {
  const code = String(row.Teacher_Code || '').trim()
  if (code) return code
  const id = row.Teacher_Id ? String(row.Teacher_Id) : ''
  if (!id) return ''
  if (cache.has(id)) return cache.get(id)
  const teacher = await Teacher.findById(id).select('Staff_Code').lean()
  const staff = String(teacher?.Staff_Code || '').trim()
  cache.set(id, staff)
  return staff
}

const classLabel = (row) =>
  [row.ClassName || row.ClassCode, row.SectionName || row.SectionCode].filter(Boolean).join(' · ')

const kolkataDateKey = (value) => {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

/**
 * One tick: find classes starting in exactly 5 minutes and notify teachers.
 * Covers the weekly timetable and the newer class schedule (permanent + today's temporary).
 */
const runClassReminders = async () => {
  const now = nowInTz()
  const targetMinutes = now.minutesOfDay + 5
  if (targetMinutes >= 24 * 60) return { checked: 0, sent: 0, skipped: 0 } // skip overnight wrap

  const targetTime = formatMinutes(targetMinutes)
  const dayName = now.dayName
  const windowStart = new Date(Date.now() - 36 * 60 * 60 * 1000)
  const windowEnd = new Date(Date.now() + 36 * 60 * 60 * 1000)

  const [timetableRows, scheduleRows] = await Promise.all([
    Timetable.find({
      Status: true,
      Day: dayName,
      Subject: { $nin: [null, ''] },
      $or: [{ Teacher_Code: { $nin: [null, ''] } }, { Teacher_Id: { $ne: null } }],
    }).lean(),
    ClassSchedule.find({
      Status: true,
      Subject: { $nin: [null, ''] },
      $or: [
        { ScheduleType: 'PERMANENT', Day: dayName },
        { ScheduleType: 'TEMPORARY', ScheduleDate: { $gte: windowStart, $lte: windowEnd } },
      ],
    }).lean(),
  ])

  const rows = [
    ...timetableRows.map((row) => ({ ...row, _source: 'timetable' })),
    ...scheduleRows
      .filter((row) => {
        if (row.ScheduleType !== 'TEMPORARY') return true
        const iso = String(row.ScheduleDate || '').slice(0, 10)
        return iso === now.dateKey || kolkataDateKey(row.ScheduleDate) === now.dateKey
      })
      .map((row) => ({ ...row, _source: 'schedule' })),
  ]

  let sent = 0
  let skipped = 0
  const teacherCache = new Map()

  for (const row of rows) {
    const startMins = parseTimeToMinutes(row.StartTime)
    if (startMins == null) {
      skipped += 1
      continue
    }
    // Match the clock minute that is 5 minutes before start.
    if (startMins !== targetMinutes) continue

    const memberId = await resolveTeacherMemberId(row, teacherCache)
    if (!memberId) {
      skipped += 1
      continue
    }

    const reminderKey = [
      'class_reminder',
      row._source,
      String(row.InstutionCode || ''),
      String(row._id),
      now.dateKey,
      targetTime,
    ].join(':')

    const existing = await announcementModel.findOne({ ReminderKey: reminderKey }).select('_id').lean()
    if (existing) {
      skipped += 1
      continue
    }

    const where = classLabel(row)
    const end = String(row.EndTime || '').trim()
    const body = [
      `${row.Teacher_Name || 'Teacher'}, your class starts in 5 minutes.`,
      `${row.Subject} · ${where}`,
      `Period ${row.Period} · ${row.StartTime}${end ? ` – ${end}` : ''}`,
      row.Room ? `Room ${row.Room}` : '',
    ]
      .filter(Boolean)
      .join(' ')

    try {
      await announcementModel.create({
        InstutionId: row.InstutionCode,
        Subject: `Class in 5 min · ${row.Subject}`,
        Announcement: body,
        Date: new Date().toLocaleDateString('en-IN', { timeZone: TZ }),
        UserType: 'Teacher',
        MemberId: memberId,
        Kind: 'class_reminder',
        ReminderKey: reminderKey,
        AnnouncementType: 'text',
      })
      sent += 1
    } catch (error) {
      skipped += 1
      logger.warn('class reminder create failed', {
        error: error.message,
        timetableId: String(row._id),
        memberId,
      })
    }
  }

  return { checked: rows.length, sent, skipped, day: dayName, targetTime, at: now.timeLabel }
}

let started = false

const startClassReminderJob = () => {
  if (started) return
  started = true
  // Every minute at second 5 — avoids racing the exact minute rollover.
  cron.schedule(
    '5 * * * * *',
    async () => {
      try {
        const result = await runClassReminders()
        if (result.sent > 0) {
          logger.info('Class reminders sent', result)
        }
      } catch (error) {
        logger.error('Class reminder job failed', { error: error.message })
      }
    },
    { timezone: TZ }
  )
  logger.info('Class reminder job scheduled (every minute, Asia/Kolkata, 5 min before class)')
}

module.exports = {
  startClassReminderJob,
  runClassReminders,
}
