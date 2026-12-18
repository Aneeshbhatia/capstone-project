const {
  createHmac,
  randomBytes,
  scrypt: scryptCallback,
  timingSafeEqual,
} = require('crypto');
const { promisify } = require('util');

const scrypt = promisify(scryptCallback);
const sessionDurationSeconds = 12 * 60 * 60;

async function hashPassword(password) {
  const salt = randomBytes(16);
  const derivedKey = await scrypt(password, salt, 64);
  return `${salt.toString('hex')}:${derivedKey.toString('hex')}`;
}

async function verifyPassword(password, passwordHash) {
  const [saltHex, keyHex] = passwordHash.split(':');
  if (!/^[a-f\d]{32}$/i.test(saltHex) || !/^[a-f\d]{128}$/i.test(keyHex)) return false;
  const expected = Buffer.from(keyHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(actual, expected);
}

function createSessionToken(user, secret, now = Date.now()) {
  if (!secret || Buffer.byteLength(secret) < 32) {
    throw Object.assign(new Error('JWT_SECRET must contain at least 32 characters'), { status: 503 });
  }
  const issuedAt = Math.floor(now / 1000);
  const payload = Buffer.from(JSON.stringify({
    sub: user._id.toString(),
    ver: Number.isInteger(user.sessionVersion) ? user.sessionVersion : 0,
    iat: issuedAt,
    exp: issuedAt + sessionDurationSeconds,
  })).toString('base64url');
  const content = `v1.${payload}`;
  const signature = createHmac('sha256', secret).update(content).digest('base64url');
  return `${content}.${signature}`;
}

function verifySessionToken(token, secret, now = Date.now()) {
  if (!secret || Buffer.byteLength(secret) < 32 || typeof token !== 'string') return null;
  const [version, payload, signature, extra] = token.split('.');
  if (version !== 'v1' || !payload || !signature || extra !== undefined) return null;
  const expectedSignature = createHmac('sha256', secret)
    .update(`${version}.${payload}`)
    .digest();
  let actualSignature;
  try {
    actualSignature = Buffer.from(signature, 'base64url');
  } catch {
    return null;
  }
  if (actualSignature.length !== expectedSignature.length
    || !timingSafeEqual(actualSignature, expectedSignature)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const currentTime = Math.floor(now / 1000);
    if (typeof claims.sub !== 'string' || !claims.sub
      || !Number.isInteger(claims.exp) || claims.exp <= currentTime
      || !Number.isInteger(claims.iat) || claims.iat > currentTime
      || (claims.ver !== undefined && (!Number.isInteger(claims.ver) || claims.ver < 0))) return null;
    return { userId: claims.sub, sessionVersion: claims.ver || 0 };
  } catch {
    return null;
  }
}

module.exports = {
  createSessionToken,
  hashPassword,
  verifyPassword,
  verifySessionToken,
};
