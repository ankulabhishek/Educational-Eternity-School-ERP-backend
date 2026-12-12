const AWS = require('aws-sdk')

const ACCESS_KEY = process.env.ACCESS_KEY
const SECRET_ACCESS_KEY = process.env.SECRET_ACCESS_KEY
const BUCKET_NAME = process.env.BUCKET_NAME
const AWS_REGION = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'ap-south-2'

const withSlash = (value, fallback) => {
  const folder = String(value || fallback).trim().replace(/^\/+/, '')
  return folder.endsWith('/') ? folder : `${folder}/`
}

const S3_FOLDERS = {
  exam: withSlash(process.env.S3_FOLDER_EXAM, 'exam-set-questions/'),
  logo: withSlash(process.env.S3_FOLDER_LOGO, 'logo/'),
  notice: withSlash(process.env.S3_FOLDER_NOTICE, 'notice/'),
  school: withSlash(process.env.S3_FOLDER_SCHOOL, 'school/'),
  students: withSlash(process.env.S3_FOLDER_STUDENTS, 'students/'),
  study: withSlash(process.env.S3_FOLDER_STUDY, 'study-materials/'),
  teachers: withSlash(process.env.S3_FOLDER_TEACHERS, 'teachers/'),
}

// Opt-in regions such as ap-south-2 only accept SigV4 requests and signed URLs.
const s3 = new AWS.S3({
  accessKeyId: ACCESS_KEY,
  secretAccessKey: SECRET_ACCESS_KEY,
  region: AWS_REGION,
  signatureVersion: 'v4',
})

const isS3Configured = () => Boolean(BUCKET_NAME && ACCESS_KEY && SECRET_ACCESS_KEY)

/** Builds an object key inside one of the bucket's top-level folders. */
const s3Key = (folder, relativePath) => {
  const prefix = S3_FOLDERS[folder] || S3_FOLDERS.school
  return `${prefix}${String(relativePath || '').replace(/^\/+/, '')}`
}

module.exports = {
  s3,
  ACCESS_KEY,
  SECRET_ACCESS_KEY,
  BUCKET_NAME,
  AWS_REGION,
  S3_FOLDERS,
  isS3Configured,
  s3Key,
}
