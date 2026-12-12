/**
 * Notify assigned teachers 10 minutes before an extra/additional class starts (in-app announcement).
 * Runs every minute in Asia/Kolkata. Dedupes via ReminderKey.
 */
const cron = require('node-cron')
const ExtraClass = require('../models/extraClassModel')
const announcementModel = require('../models/announcementModel')
const { logger } = require('../utils/logger')

const TZ = 'Asia/Kolkata'
const LEAD_MINUTES = 10

const pad2 = (n) => String(n).padStart(2, '0')

const nowInTz = () => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date())
  const get = (type) => parts.find((p) => p.type === type)?.value || ''
  const hour = Number(get('hour') === '24' ? '0' : get('hour'))
  const minute = Number(get('minute'))
  return {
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

const classLabel = (row) =>
  [row.ClassName || row.ClassCode, row.SectionName || row.SectionCode].filter(Boolean).join(' · ')

/**
 * One tick: find extra classes starting in exactly LEAD_MINUTES and notify teachers.
 */
const runExtraClassReminders = async () => {
  const now = nowInTz()
  const targetMinutes = now.minutesOfDay + LEAD_MINUTES
  if (targetMinutes >= 24 * 60) return { checked: 0, sent: 0, skipped: 0 }

  const targetTime = formatMinutes(targetMinutes)

  const rows = await ExtraClass.find({
    Status: 'Scheduled',
    DateKey: now.dateKey,
    Teacher_Code: { $nin: [null, ''] },
    Subject: { $nin: [null, ''] },
  }).lean()

  let sent = 0
  let skipped = 0

  for (const row of rows) {
    const startMins = parseTimeToMinutes(row.StartTime)
    if (startMins == null) {
      skipped += 1
      continue
    }
    if (startMins !== targetMinutes) continue

    const memberId = String(row.Teacher_Code || '').trim()
    if (!memberId) {
      skipped += 1
      continue
    }

    const reminderKey = [
      'extra_class_reminder',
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
      `${row.Teacher_Name || 'Teacher'}, your extra class starts in ${LEAD_MINUTES} minutes.`,
      `${row.Subject}${where ? ` · ${where}` : ''}`,
      `${row.StartTime}${end ? ` – ${end}` : ''}`,
      row.Room ? `Room ${row.Room}` : '',
      row.Notes ? row.Notes : '',
    ]
      .filter(Boolean)
      .join(' ')

    try {
      await announcementModel.create({
        InstutionId: row.InstutionCode,
        Subject: `Extra class in ${LEAD_MINUTES} min · ${row.Subject}`,
        Announcement: body,
        Date: new Date().toLocaleDateString('en-IN', { timeZone: TZ }),
        UserType: 'Teacher',
        MemberId: memberId,
        Kind: 'extra_class_reminder',
        ReminderKey: reminderKey,
        AnnouncementType: 'text',
      })
      sent += 1
    } catch (error) {
      skipped += 1
      logger.warn('extra class reminder create failed', {
        error: error.message,
        extraClassId: String(row._id),
        memberId,
      })
    }
  }

  return { checked: rows.length, sent, skipped, targetTime, at: now.timeLabel, dateKey: now.dateKey }
}

let started = false

const startExtraClassReminderJob = () => {
  if (started) return
  started = true
  cron.schedule(
    '8 * * * * *',
    async () => {
      try {
        const result = await runExtraClassReminders()
        if (result.sent > 0) {
          logger.info('Extra class reminders sent', result)
        }
      } catch (error) {
        logger.error('Extra class reminder job failed', { error: error.message })
      }
    },
    { timezone: TZ }
  )
  logger.info(
    `Extra class reminder job scheduled (every minute, Asia/Kolkata, ${LEAD_MINUTES} min before class)`
  )
}

module.exports = {
  startExtraClassReminderJob,
  runExtraClassReminders,
  LEAD_MINUTES,
}
