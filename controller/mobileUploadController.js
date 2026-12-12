const path = require('path')
const multer = require('multer')
const { s3, BUCKET_NAME, S3_FOLDERS, isS3Configured, s3Key } = require('../utils/s3Storage')

const FOLDER_ALIASES = {
  exam: 'exam',
  'exam-set-questions': 'exam',
  logo: 'logo',
  notice: 'notice',
  school: 'school',
  students: 'students',
  student: 'students',
  'study-materials': 'study',
  study: 'study',
  teachers: 'teachers',
  teacher: 'teachers',
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
})

const sanitizeSegment = (value) =>
  String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')

const resolveFolder = (raw) => FOLDER_ALIASES[String(raw || '').trim().toLowerCase()] || 'school'

const uploadMiddleware = upload.single('file')

const uploadMobileFile = async (req, res) => {
  try {
    if (!isS3Configured()) {
      return res.status(500).json({ success: false, message: 'File storage is not configured' })
    }
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Choose a file to upload' })
    }

    const folder = resolveFolder(req.body.folder || req.query.folder)
    const schoolCode = sanitizeSegment(req.user?.InstutionCode || 'shared') || 'shared'
    const owner = sanitizeSegment(req.user?.MemberId || req.user?.UserName || '')
    const original = sanitizeSegment(path.parse(req.file.originalname || '').name) || 'file'
    const ext = path.extname(req.file.originalname || '').toLowerCase()
    const key = s3Key(folder, `${schoolCode}/${owner ? `${owner}/` : ''}${original}-${Date.now()}${ext}`)

    const uploaded = await s3
      .upload({
        Bucket: BUCKET_NAME,
        Key: key,
        Body: req.file.buffer,
        ContentType: req.file.mimetype || 'application/octet-stream',
      })
      .promise()

    const signedUrl = await s3.getSignedUrlPromise('getObject', {
      Bucket: BUCKET_NAME,
      Key: uploaded.Key,
      Expires: 60 * 60,
    })

    return res.status(201).json({
      success: true,
      message: 'File uploaded',
      data: {
        key: uploaded.Key,
        url: signedUrl,
        location: uploaded.Location,
        folder: S3_FOLDERS[folder],
        contentType: req.file.mimetype,
        size: req.file.size,
        originalName: req.file.originalname,
      },
    })
  } catch (error) {
    console.error('Mobile upload failed:', error.code || error.message)
    return res.status(500).json({
      success: false,
      message: error.message || 'Could not upload the file',
    })
  }
}

const signedFileUrl = async (req, res) => {
  try {
    const key = String(req.query.key || '').trim()
    const school = sanitizeSegment(req.user?.InstutionCode || '')
    const isSuperAdmin = String(req.user?.UserType || '').toLowerCase().replace(/\s+/g, '') === 'superadmin'
    if (!key) return res.status(400).json({ success: false, message: 'key is required' })
    if (!isSuperAdmin && school && !key.includes(`/${school}/`) && !key.startsWith(`${school}/`)) {
      return res.status(403).json({ success: false, message: 'This file belongs to another school' })
    }
    const url = await s3.getSignedUrlPromise('getObject', { Bucket: BUCKET_NAME, Key: key, Expires: 60 * 60 })
    return res.json({ success: true, data: { url } })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not open the file' })
  }
}

const listFolders = async (_req, res) => {
  return res.json({
    success: true,
    data: Object.keys(FOLDER_ALIASES),
    folders: {
      exam: S3_FOLDERS.exam,
      logo: S3_FOLDERS.logo,
      notice: S3_FOLDERS.notice,
      school: S3_FOLDERS.school,
      students: S3_FOLDERS.students,
      'study-materials': S3_FOLDERS.study,
      teachers: S3_FOLDERS.teachers,
    },
  })
}

module.exports = {
  uploadMiddleware,
  uploadMobileFile,
  signedFileUrl,
  listFolders,
}
