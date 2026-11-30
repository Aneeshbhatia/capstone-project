const User = require('../models/User');
const { hashPassword } = require('./auth');

async function ensureAdminAccount() {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email && !password) return;
  if (!email || !password) {
    throw new Error('Set both ADMIN_EMAIL and ADMIN_PASSWORD to configure the administrator account');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    || email.length > 254 || password.length < 12 || password.length > 128) {
    throw new Error('ADMIN_EMAIL must be valid and ADMIN_PASSWORD must be 12 to 128 characters');
  }

  const existing = await User.findOne({ email });
  if (existing) {
    if (existing.role !== 'admin') {
      throw new Error('ADMIN_EMAIL belongs to a non-administrator account');
    }
    return;
  }
  await User.create({
    name: process.env.ADMIN_NAME?.trim() || 'Administrator',
    email,
    passwordHash: await hashPassword(password),
    role: 'admin',
  });
}

module.exports = { ensureAdminAccount };
