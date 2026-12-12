const bcrypt = require('bcryptjs')
const jwt = require('jsonwebtoken')
const User = require('../models/User')
const Institution = require('../models/InstutionModel')
const { SystemSettings } = require('../models/academicYearModel')
const { getJwtAccessSecret, getJwtRefreshSecret } = require('../utils/jwtConfig')
const { createAuditLog } = require('../utils/auditLog')
const { s3, BUCKET_NAME, isS3Configured } = require('../utils/s3Storage')

const tokenExpiry = process.env.JWT_EXPIRES_IN || '7d'

const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const buildCredentialMatch = (rawUsername) => {
  const u = String(rawUsername || '')
    .trim()
    .replace(/\u200B/g, '')
  if (!u) return null
  const emailOrUserRegex = new RegExp(`^${escapeRegex(u)}$`, 'i')
  return {
    $or: [
      { Email: emailOrUserRegex },
      { Phone: u },
      { UserName: emailOrUserRegex },
      { MemberId: emailOrUserRegex },
    ],
  }
}

const signedLogo = async (key) => {
  if (!key || !isS3Configured()) return ''
  try {
    return await s3.getSignedUrlPromise('getObject', { Bucket: BUCKET_NAME, Key: key, Expires: 6 * 60 * 60 })
  } catch {
    return ''
  }
}

/** School name, logo, contact details for the branded mobile header. */
const loadSchoolBrand = async (institutionCode) => {
  const code = String(institutionCode || '').trim()
  if (!code) return { code: '', name: '', logo: '', address: '', phone: '', email: '' }
  const codeMatch = new RegExp(`^${escapeRegex(code)}$`, 'i')
  const [school, settings] = await Promise.all([
    Institution.findOne({ Instution_Id: codeMatch })
      .select('Instution_Name Logo Address District State Contact_Number Email')
      .lean(),
    SystemSettings.findOne({ InstutionCode: codeMatch })
      .select('School_Name School_Logo Address Contact_Phone Contact_Email Settings')
      .lean(),
  ])
  const docs = settings?.Settings?.Documents || {}
  const logo = (await signedLogo(docs.LogoKey)) || docs.LogoUrl || settings?.School_Logo || school?.Logo || ''
  return {
    code,
    name: school?.Instution_Name || settings?.School_Name || code,
    logo,
    address:
      settings?.Address ||
      [school?.Address, school?.District, school?.State].filter(Boolean).join(', '),
    phone: settings?.Contact_Phone || school?.Contact_Number || '',
    email: settings?.Contact_Email || school?.Email || '',
  }
}

const normalizeUserType = (value) =>
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')

const isPlatformType = (userType) => {
  const t = normalizeUserType(userType)
  return t === 'superadmin' || t === 'management'
}

const passwordMatches = async (password, stored) => {
  const looksBcrypt =
    typeof stored === 'string' &&
    (/^\$2[ab]\$\d{2}\$/.test(stored) || /^\$2y\$\d{2}\$/.test(stored))
  if (looksBcrypt) return bcrypt.compare(password, stored)
  if (stored != null && password != null) return String(password) === String(stored)
  return false
}

/**
 * Mobile login: username/email/phone + password only.
 * Optional InstutionCode when the same credential exists in more than one school.
 * UserType is resolved from the database — clients must not send a role picker.
 */
const mobileLogin = async (req, res) => {
  const username = String(req.body.username || req.body.email || '')
    .trim()
    .replace(/\u200B/g, '')
  const password = String(req.body.password ?? req.body.Password ?? '')
    .replace(/\u200B/g, '')
    .trim()
  const institutionCode = String(
    req.body.InstutionCode || req.body.InstitutionCode || req.headers['x-target-institution-code'] || ''
  ).trim()

  try {
    const credentialMatch = buildCredentialMatch(username)
    if (!credentialMatch || !password) {
      return res.status(401).json({ success: false, code: 401, message: 'Invalid credentials' })
    }

    let candidates = await User.find(credentialMatch).limit(20)
    if (!candidates.length) {
      return res.status(401).json({ success: false, code: 401, message: 'Invalid credentials' })
    }

    const matched = []
    for (const row of candidates) {
      if (await passwordMatches(password, row.Password)) matched.push(row)
    }
    if (!matched.length) {
      return res.status(401).json({ success: false, code: 401, message: 'Invalid credentials' })
    }

    let user = null
    if (institutionCode) {
      user =
        matched.find(
          (row) =>
            String(row.InstutionCode || '').trim().toLowerCase() === institutionCode.toLowerCase()
        ) || null
      if (!user) {
        return res.status(401).json({
          success: false,
          code: 401,
          message: 'No account found for this school code with those credentials',
        })
      }
    } else if (matched.length === 1) {
      user = matched[0]
    } else {
      const schools = matched.map((row) => ({
        InstutionCode: row.InstutionCode,
        InstutionName: row.InstutionName || row.InstutionCode,
        UserType: row.UserType,
      }))
      return res.status(409).json({
        success: false,
        code: 409,
        message: 'This login is used in more than one school. Enter your school code to continue.',
        data: { requiresInstitutionCode: true, schools },
      })
    }

    if (user.Active === false) {
      return res.status(403).json({
        success: false,
        code: 403,
        message: 'This account is inactive. Please contact the school admin.',
      })
    }
    const platformAccess = require('../utils/platformAccess')
    if (platformAccess.isManagementRole(user.UserType) && await platformAccess.managementLoginBlocked(user, 'mobile')) {
      return res.status(403).json(platformAccess.blockedResponse('mobile', 'group'))
    }
    if (!isPlatformType(user.UserType) && await platformAccess.isAccessBlocked(user.InstutionCode, 'mobile')) {
      return res.status(403).json(platformAccess.blockedResponse('mobile'))
    }

    let institutionName = user.InstutionName || ''
    let institutionLogo = ''
    let brand = null
    if (!isPlatformType(user.UserType) && user.InstutionCode) {
      brand = await loadSchoolBrand(user.InstutionCode)
      institutionName = brand.name || institutionName
      institutionLogo = brand.logo
    }

    const userTokenJSON = {
      FirstName: user.FirstName,
      LastName: user.LastName,
      Phone: user.Phone,
      UserName: user.UserName,
      InstutionCode: user.InstutionCode,
      InstutionName: institutionName,
      UserType: user.UserType,
      PermissionSet: user.PermissionSet,
      Email: user.Email,
      MemberId: user.MemberId,
      MemberCode: user.MemberId,
      Avatar: user.Avatar || '',
      SchoolGroupCode: user.SchoolGroupCode || '',
      userId: user._id,
      client: 'mobile',
    }

    await User.findByIdAndUpdate(user._id, {
      $set: {
        Verified: true,
        LastLoginAt: new Date(),
        LastLoginIp: req.ip || req.headers['x-forwarded-for'] || '',
      },
    })

    const token = jwt.sign(userTokenJSON, getJwtAccessSecret(), { expiresIn: tokenExpiry })
    const refreshTokenJwt = jwt.sign(userTokenJSON, getJwtRefreshSecret(), { expiresIn: tokenExpiry })

    const responseUser = {
      _id: user._id,
      FirstName: user.FirstName,
      LastName: user.LastName,
      email: user.Email,
      Email: user.Email,
      UserName: user.UserName,
      InstutionCode: user.InstutionCode,
      InstutionName: institutionName,
      InstitutionLogo: institutionLogo,
      School: brand,
      MemberId: user.MemberId,
      UserType: user.UserType,
      Phone: user.Phone,
      Avatar: user.Avatar || '',
      avatar: user.Avatar || '',
      SchoolGroupCode: user.SchoolGroupCode || '',
      token,
      refreshtoken: refreshTokenJwt,
      client: 'mobile',
    }

    res.json({
      success: true,
      message: 'Login Successful',
      data: responseUser,
      code: 200,
    })

    req.user = userTokenJSON
    createAuditLog({
      req,
      eventType: 'LOGIN',
      feature: 'Mobile Authentication',
      meta: { login: true, client: 'mobile' },
    }).catch(() => {})
  } catch (error) {
    console.error('Mobile login failed:', error)
    res.status(500).json({
      success: false,
      code: 500,
      message: process.env.NODE_ENV === 'production' ? 'Login failed' : error.message,
    })
  }
}

const mobileSession = async (req, res) => {
  try {
    if (!req.user?.userId && !req.user?.Email) {
      return res.status(401).json({ success: false, message: 'Not signed in' })
    }
    const user = await User.findById(req.user.userId || undefined)
      .select('-Password')
      .lean()
    if (!user && req.user.Email) {
      return res.json({ success: true, data: req.user })
    }
    if (!user) return res.status(401).json({ success: false, message: 'Session expired' })
    let institutionName = user.InstutionName || ''
    let brand = null
    if (!isPlatformType(user.UserType) && user.InstutionCode) {
      brand = await loadSchoolBrand(user.InstutionCode)
      institutionName = brand.name || institutionName
    }
    return res.json({
      success: true,
      data: {
        ...user,
        InstutionName: institutionName,
        InstitutionLogo: brand?.logo || '',
        School: brand,
      },
    })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load session' })
  }
}

/** Branding for the school currently in context (own school, or the one a SuperAdmin/Management user picked). */
const schoolBrand = async (req, res) => {
  try {
    const brand = await loadSchoolBrand(req.user?.InstutionCode)
    return res.json({ success: true, data: brand })
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Could not load school' })
  }
}

module.exports = { mobileLogin, mobileSession, schoolBrand }
