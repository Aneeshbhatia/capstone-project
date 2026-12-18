const mongoose = require('mongoose');
const User = require('../models/User');
const { verifySessionToken } = require('../services/auth');

async function requireAuth(req, res, next) {
  try {
    const authorization = req.get('authorization') || '';
    const match = authorization.match(/^Bearer ([^\s]+)$/i);
    const claims = match && verifySessionToken(match[1], process.env.JWT_SECRET);
    if (!claims || !mongoose.Types.ObjectId.isValid(claims.userId)) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const user = await User.findById(claims.userId)
      .select('name email role isActive sessionVersion')
      .select('+sessionVersion')
      .lean();
    if (!user || user.isActive === false || (user.sessionVersion || 0) !== claims.sessionVersion) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    res.status(403).json({ error: 'Administrator access required' });
    return;
  }
  next();
}

function requireStaff(req, res, next) {
  if (!req.user || !['admin', 'staff'].includes(req.user.role)) {
    res.status(403).json({ error: 'Staff access required' });
    return;
  }
  next();
}

module.exports = { requireAdmin, requireAuth, requireStaff };
