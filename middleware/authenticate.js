const jwt = require('jsonwebtoken');
const { logger } = require('../utils/logger');
const { getJwtAccessSecret } = require('../utils/jwtConfig');
const {
  isSuperAdminRole,
  isManagementRole,
  requestPlatform,
  isAccessBlocked,
  managementTargetBlocked,
  blockedResponse,
} = require('../utils/platformAccess');

/**
 * Authentication middleware
 * Verifies JWT token and attaches user to request
 */
const authenticate = async (req, res, next) => {
  try {
    // Get token from header
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required. Please provide a valid token.',
        code: 401
      });
    }

    // Extract token
    const token = authHeader.split(' ')[1];

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required. Please provide a valid token.',
        code: 401
      });
    }

    const decoded = jwt.verify(token, getJwtAccessSecret());

    // Only Super Admin can use a platform after it is blocked. Management is stopped for a blocked school.
    const homeCode = String(decoded.InstutionCode || '').trim()
    if (!isSuperAdminRole(decoded.UserType)) {
      const platform = requestPlatform({ headers: req.headers, originalUrl: req.originalUrl, user: decoded })
      if (isManagementRole(decoded.UserType)) {
        const target = String(req.headers['x-target-institution-code'] || '').trim()
        if (target && await managementTargetBlocked(decoded, platform, target)) {
          return res.status(403).json(blockedResponse(platform))
        }
      } else if (await isAccessBlocked(homeCode, platform)) {
        return res.status(403).json(blockedResponse(platform))
      }
    }

    // Attach user to request
    req.user = decoded;

    // SuperAdmin can operate in selected institution context.
    const normalizedUserType = String(req.user?.UserType || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '');
    const targetInstitutionCode = String(req.headers['x-target-institution-code'] || '').trim();

    if (normalizedUserType === 'superadmin' && targetInstitutionCode) {
      req.user.InstutionCode = targetInstitutionCode;
      req.user.SelectedInstitutionCode = targetInstitutionCode;
    } else if (normalizedUserType === 'management' && targetInstitutionCode) {
      const { institutionCodesForUser } = require('../utils/schoolGroupAccess');
      const codes = await institutionCodesForUser(req.user);
      if (codes.includes(targetInstitutionCode)) {
        req.user.InstutionCode = targetInstitutionCode;
        req.user.SelectedInstitutionCode = targetInstitutionCode;
      }
    }

    next();
  } catch (error) {
    logger.warn('Authentication failed:', {
      error: error.message,
      url: req.originalUrl,
      ip: req.ip
    });

    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        success: false,
        message: 'Token expired. Please login again.',
        code: 401
      });
    }

    if (error.name === 'JsonWebTokenError') {
      return res.status(401).json({
        success: false,
        message: 'Invalid token. Please login again.',
        code: 401
      });
    }

    res.status(401).json({
      success: false,
      message: 'Authentication failed. Please login again.',
      code: 401
    });
  }
};

module.exports = authenticate;
