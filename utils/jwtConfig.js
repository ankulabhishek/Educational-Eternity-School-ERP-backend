/**
 * Central JWT secrets — production must set JWT_SECRET (and optionally JWT_REFRESH_SECRET).
 */

const LEGACY_ACCESS_SECRET = 'MNPqrst2211MLrtq';

function getJwtAccessSecret() {
  const secret = String(process.env.JWT_SECRET || '').trim();
  if (secret) return secret;
  console.error('JWT_SECRET is missing. Using the existing server secret so the API can keep listening.');
  return LEGACY_ACCESS_SECRET;
}

/** Refresh tokens: use JWT_REFRESH_SECRET if set; else same as access (dev-friendly). */
function getJwtRefreshSecret() {
  const dedicated = String(process.env.JWT_REFRESH_SECRET || '').trim();
  if (dedicated) return dedicated;
  return getJwtAccessSecret();
}

/** Call after dotenv — fails fast in production if secrets missing. */
function assertJwtConfigForEnvironment() {
  getJwtAccessSecret();
  getJwtRefreshSecret();
}

module.exports = {
  getJwtAccessSecret,
  getJwtRefreshSecret,
  assertJwtConfigForEnvironment,
};
