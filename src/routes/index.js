const express = require('express');
const mongoose = require('mongoose');
const { rateLimit } = require('express-rate-limit');
const Appointment = require('../models/Appointment');
const Counter = require('../models/Counter');
const Service = require('../models/Service');
const SlotReservation = require('../models/SlotReservation');
const Token = require('../models/Token');
const User = require('../models/User');
const { requireAdmin, requireAuth, requireStaff } = require('../middleware/auth');
const { createSessionToken, hashPassword, verifyPassword } = require('../services/auth');
const { createToken, estimateWait } = require('../services/queue');
const { getPositionInQueue } = require('../services/queue-core');
const { recommendSlots } = require('../services/recommendations');
const {
  publishAdminUpdate,
  publishBoardUpdate,
  revokeUserSockets,
} = require('../services/live-board');
const {
  releaseCapacity,
  reserveCapacity,
  slotStartAt,
} = require('../services/appointment-capacity');
const { isSlotAllowed, normalizeSchedule } = require('../services/counter-schedule');
const { getTimeZone } = require('../services/time');

const router = express.Router();
const sendRateLimitError = (req, res, next, options) => {
  res.status(options.statusCode).json({ error: 'Too many requests. Please try again shortly.' });
};
const publicReadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: sendRateLimitError,
});
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const activeAppointmentStatuses = ['booked', 'checking_in', 'checked_in'];
const tokenStatuses = ['waiting', 'serving', 'completed', 'no_show', 'cancelled'];
const appointmentStatuses = ['booked', 'checking_in', 'checked_in', 'completed', 'no_show', 'cancelled'];

function text(value, field, max = 100, required = true) {
  if (typeof value !== 'string') {
    if (!required && value === undefined) return undefined;
    throw fail(`${field} must be a string`);
  }
  const result = value.trim();
  if ((required && !result) || result.length > max || /[\u0000-\u001f\u007f]/.test(result)) {
    throw fail(`${field} is invalid`);
  }
  return result;
}

function pageOptions(query, defaultLimit = 100, maxLimit = 100) {
  const limit = query.limit === undefined ? defaultLimit : Number(query.limit);
  const page = query.page === undefined ? 1 : Number(query.page);
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
    throw fail(`limit must be between 1 and ${maxLimit}`);
  }
  if (!Number.isInteger(page) || page < 1 || page > 10000) throw fail('page must be between 1 and 10000');
  return { limit, page, skip: (page - 1) * limit };
}

function setPaginationHeaders(res, page, limit, total) {
  res.set('X-Page', String(page));
  res.set('X-Limit', String(limit));
  res.set('X-Total-Count', String(total));
}

async function assertServiceActive(service) {
  const configured = await Service.findOne({ name: service }).select('isActive').lean();
  if (!configured || configured.isActive === false) throw fail('Service is unavailable', 409);
}

async function releaseAppointmentCapacity(appointment) {
  await releaseCapacity(
    appointment.counterId,
    appointment.scheduledAt,
    appointment.slotDurationMinutes || 30,
    undefined,
    appointment.reservationSlotStart,
  );
}

async function attachLiveQueueMetrics(tokens) {
  const active = tokens.filter((token) => ['waiting', 'serving'].includes(token.status) && token.counterId);
  const groups = new Map();
  for (const token of active) {
    const counter = token.counterId;
    const key = String(counter._id);
    if (!groups.has(key)) groups.set(key, { counter, tokens: [] });
    groups.get(key).tokens.push(token);
  }
  const metrics = new Map();
  await Promise.all([...groups.values()].map(async (group) => {
    const now = new Date();
    const [estimate, waiting] = await Promise.all([
      estimateWait(group.counter, group.tokens[0].service, now),
      Token.find({
        counterId: group.counter._id,
        status: 'waiting',
      }).select('_id createdAt status').lean(),
    ]);
    group.tokens.forEach((token) => {
      metrics.set(String(token._id), {
        waitMinutes: estimate.waitMinutes,
        queuePosition: token.status === 'waiting'
          ? getPositionInQueue(waiting, token._id)
          : null,
      });
    });
  }));
  return tokens.map((token) => ({
    ...token,
    ...(metrics.get(String(token._id)) || { waitMinutes: null, queuePosition: null }),
  }));
}

router.post('/auth/register', async (req, res, next) => {
  try {
    const body = req.body || {};
    const name = text(body.name, 'name');
    const email = text(body.email, 'email', 254).toLowerCase();
    const { password } = body;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail('A valid email address is required');
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      throw fail('Password must be between 8 and 128 characters');
    }
    const user = await User.create({
      name,
      email,
      passwordHash: await hashPassword(password),
      role: 'student',
    });
    const profile = { id: user._id.toString(), name: user.name, email: user.email, role: user.role };
    res.status(201).json({
      user: profile,
      token: createSessionToken(user, process.env.JWT_SECRET),
    });
  } catch (error) {
    next(error);
  }
});

router.post('/auth/login', async (req, res, next) => {
  try {
    const body = req.body || {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (email.length > 254 || password.length > 128) {
      throw fail('Email or password is incorrect', 401);
    }
    const user = await User.findOne({ email }).select('+passwordHash +sessionVersion');
    if (!user || user.isActive === false || !(await verifyPassword(password, user.passwordHash))) {
      throw fail('Email or password is incorrect', 401);
    }
    const profile = { id: user._id.toString(), name: user.name, email: user.email, role: user.role };
    res.json({
      user: profile,
      token: createSessionToken(user, process.env.JWT_SECRET),
    });
  } catch (error) {
    next(error);
  }
});

router.get('/auth/me', requireAuth, (req, res) => {
  res.json({
    user: {
      id: req.user._id.toString(),
      name: req.user.name,
      email: req.user.email,
      role: req.user.role,
    },
  });
});

router.post('/auth/logout', requireAuth, async (req, res, next) => {
  try {
    await User.updateOne({ _id: req.user._id }, { $inc: { sessionVersion: 1 } });
    revokeUserSockets(req.user._id.toString());
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

router.post('/counters', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const body = req.body || {};
    if (Object.keys(body).some((key) => ![
      'name', 'code', 'services', 'capacity', 'avgServiceMinutes',
      'operatingHours', 'slotDurationMinutes', 'breaks', 'daysOfWeek',
    ].includes(key))) {
      throw fail('Unknown counter field');
    }
    const name = text(body.name, 'name');
    const code = text(body.code, 'code', 20).toUpperCase();
    const services = body.services === undefined ? [] : body.services;
    if (!Array.isArray(services) || services.length > 50
      || services.some((service) => typeof service !== 'string' || !service.trim())) {
      throw fail('services must be an array of service names');
    }
    for (const field of ['capacity', 'avgServiceMinutes']) {
      if (body[field] !== undefined && (!Number.isInteger(body[field]) || body[field] < 1)) {
        throw fail(`${field} must be a positive integer`);
      }
    }
    const schedule = normalizeSchedule(body);
    const counter = await Counter.create({
      name, code, services: services.map((service) => service.trim()),
      capacity: body.capacity, avgServiceMinutes: body.avgServiceMinutes,
      operatingHours: schedule.operatingHours,
      slotDurationMinutes: schedule.slotDurationMinutes,
      breaks: schedule.breaks,
      daysOfWeek: schedule.daysOfWeek,
    });
    publishBoardUpdate({ type: 'counter.created', counterId: counter._id.toString() });
    res.status(201).json(counter);
  } catch (error) {
    next(error);
  }
});

router.get('/counters', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    res.json(await Counter.find().sort({ name: 1 }).lean());
  } catch (error) {
    next(error);
  }
});

router.patch('/counters/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    if (!validId(req.params.id)) throw fail('Invalid counter id');
    const allowed = [
      'name', 'code', 'services', 'capacity', 'avgServiceMinutes', 'isActive',
      'operatingHours', 'slotDurationMinutes', 'breaks', 'daysOfWeek',
    ];
    const body = req.body || {};
    if (Object.keys(body).some((key) => !allowed.includes(key))) throw fail('Unknown counter field');
    const updates = { ...body };
    if (updates.name !== undefined) updates.name = text(updates.name, 'name');
    if (updates.code !== undefined) updates.code = text(updates.code, 'code', 20).toUpperCase();
    if (updates.services !== undefined) {
      if (!Array.isArray(updates.services) || updates.services.length > 50
        || updates.services.some((service) => typeof service !== 'string' || !service.trim())) {
        throw fail('services must be an array of service names');
      }
      updates.services = updates.services.map((service) => service.trim());
    }
    if (updates.isActive !== undefined && typeof updates.isActive !== 'boolean') {
      throw fail('isActive must be a boolean');
    }
    for (const field of ['capacity', 'avgServiceMinutes']) {
      if (updates[field] !== undefined && (!Number.isInteger(updates[field]) || updates[field] < 1)) {
        throw fail(`${field} must be a positive integer`);
      }
    }
    if (!Object.keys(updates).length) throw fail('No counter fields to update');
    const existing = await Counter.findById(req.params.id).lean();
    if (!existing) throw fail('Counter not found', 404);
    const schedule = normalizeSchedule({ ...existing, ...updates });
    const oldSchedule = normalizeSchedule(existing);
    const scheduleChanged = JSON.stringify({
      operatingHours: oldSchedule.operatingHours,
      slotDurationMinutes: oldSchedule.slotDurationMinutes,
      breaks: oldSchedule.breaks,
      daysOfWeek: oldSchedule.daysOfWeek,
    }) !== JSON.stringify({
      operatingHours: schedule.operatingHours,
      slotDurationMinutes: schedule.slotDurationMinutes,
      breaks: schedule.breaks,
      daysOfWeek: schedule.daysOfWeek,
    });
    if (scheduleChanged && await Appointment.exists({
      counterId: req.params.id,
      scheduledAt: { $gte: new Date() },
      status: { $in: activeAppointmentStatuses },
    })) {
      throw fail('Cannot change operating schedule while future appointments are booked', 409);
    }
    updates.operatingHours = schedule.operatingHours;
    updates.slotDurationMinutes = schedule.slotDurationMinutes;
    updates.breaks = schedule.breaks;
    updates.daysOfWeek = schedule.daysOfWeek;
    const counter = await Counter.findByIdAndUpdate(req.params.id, updates, {
      new: true, runValidators: true,
    });
    if (!counter) throw fail('Counter not found', 404);
    publishBoardUpdate({ type: 'counter.updated', counterId: counter._id.toString() });
    res.json(counter);
  } catch (error) {
    next(error);
  }
});

router.delete('/counters/:id', requireAuth, requireAdmin, async (req, res, next) => {
      try {
        if (!validId(req.params.id)) throw fail('Invalid counter id');
        const counter = await Counter.findByIdAndUpdate(req.params.id, { isActive: false }, { new: true });
        if (!counter) throw fail('Counter not found', 404);
        publishBoardUpdate({ type: 'counter.deactivated', counterId: counter._id.toString() });
        res.json(counter);
      } catch (error) {
        next(error);
      }
    });

    router.get('/services', publicReadLimiter, async (req, res, next) => {
      try {
        res.json(await Service.find({ isActive: true }).sort({ name: 1 }).lean());
      } catch (error) {
        next(error);
      }
    });

    router.post('/services', requireAuth, requireAdmin, async (req, res, next) => {
      try {
        const name = text(req.body && req.body.name, 'name');
        const description = text(req.body && req.body.description || '', 'description', 500, false) || '';
        const service = await Service.create({ name, description });
        publishAdminUpdate({ type: 'service.created', serviceId: service._id.toString() });
        res.status(201).json(service);
      } catch (error) {
        next(error);
      }
    });

    router.patch('/services/:id', requireAuth, requireAdmin, async (req, res, next) => {
      try {
        if (!validId(req.params.id)) throw fail('Invalid service id');
        const body = req.body || {};
        if (Object.keys(body).some((key) => !['name', 'description', 'isActive'].includes(key))) {
          throw fail('Unknown service field');
        }
        const updates = {};
        if (body.name !== undefined) updates.name = text(body.name, 'name');
        if (body.description !== undefined) updates.description = text(body.description, 'description', 500, false);
        if (body.isActive !== undefined) {
          if (typeof body.isActive !== 'boolean') throw fail('isActive must be a boolean');
          updates.isActive = body.isActive;
        }
        if (!Object.keys(updates).length) throw fail('No service fields to update');
        const service = await Service.findByIdAndUpdate(req.params.id, updates, {
          new: true, runValidators: true,
        });
        if (!service) throw fail('Service not found', 404);
        publishAdminUpdate({ type: 'service.updated', serviceId: service._id.toString() });
        res.json(service);
      } catch (error) {
        next(error);
      }
    });

    router.delete('/services/:id', requireAuth, requireAdmin, async (req, res, next) => {
      try {
        if (!validId(req.params.id)) throw fail('Invalid service id');
        const service = await Service.findByIdAndUpdate(req.params.id, { isActive: false }, { new: true });
        if (!service) throw fail('Service not found', 404);
        publishAdminUpdate({ type: 'service.deactivated', serviceId: service._id.toString() });
        res.json(service);
      } catch (error) {
        next(error);
      }
    });

    router.get('/staff', requireAuth, requireAdmin, async (req, res, next) => {
      try {
        res.json(await User.find({ role: 'staff' }).select('name email role isActive createdAt').sort({ name: 1 }).lean());
      } catch (error) {
        next(error);
      }
    });

    router.post('/staff', requireAuth, requireAdmin, async (req, res, next) => {
      try {
        const body = req.body || {};
        const name = text(body.name, 'name');
        const email = text(body.email, 'email', 254).toLowerCase();
        const password = body.password;
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail('A valid email address is required');
        if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
          throw fail('Password must be between 12 and 128 characters');
        }
        const staff = await User.create({ name, email, passwordHash: await hashPassword(password), role: 'staff' });
        res.status(201).json({ id: staff._id, name: staff.name, email: staff.email, role: staff.role });
      } catch (error) {
        next(error);
      }
    });

    router.patch('/staff/:id', requireAuth, requireAdmin, async (req, res, next) => {
      try {
        if (!validId(req.params.id)) throw fail('Invalid staff id');
        const body = req.body || {};
        if (Object.keys(body).some((key) => !['name', 'email', 'password', 'isActive'].includes(key))) {
          throw fail('Unknown staff field');
        }
        const staff = await User.findOne({ _id: req.params.id, role: 'staff' }).select('+sessionVersion');
        if (!staff) throw fail('Staff account not found', 404);
        let revokeSessions = false;
        if (body.name !== undefined) staff.name = text(body.name, 'name');
        if (body.email !== undefined) {
          const email = text(body.email, 'email', 254).toLowerCase();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail('A valid email address is required');
          staff.email = email;
          staff.sessionVersion += 1;
          revokeSessions = true;
        }
        if (body.password !== undefined) {
          if (typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 128) {
            throw fail('Password must be between 12 and 128 characters');
          }
          staff.passwordHash = await hashPassword(body.password);
          staff.sessionVersion += 1;
          revokeSessions = true;
        }
        if (body.isActive !== undefined) {
          if (typeof body.isActive !== 'boolean') throw fail('isActive must be a boolean');
          staff.isActive = body.isActive;
          if (!body.isActive) {
            staff.sessionVersion += 1;
            revokeSessions = true;
          }
        }
        await staff.save();
        if (revokeSessions) revokeUserSockets(staff._id.toString());
        res.json({ id: staff._id, name: staff.name, email: staff.email, role: staff.role, isActive: staff.isActive });
      } catch (error) {
        next(error);
      }
    });

    router.delete('/staff/:id', requireAuth, requireAdmin, async (req, res, next) => {
      try {
        if (!validId(req.params.id)) throw fail('Invalid staff id');
        const staff = await User.findOneAndUpdate(
          { _id: req.params.id, role: 'staff' },
          { isActive: false, $inc: { sessionVersion: 1 } },
          { new: true },
        );
        if (!staff) throw fail('Staff account not found', 404);
        revokeUserSockets(staff._id.toString());
        res.status(204).end();
      } catch (error) {
        next(error);
      }
});

router.get('/recommendations', publicReadLimiter, async (req, res, next) => {
  try {
    const from = req.query.from ? new Date(req.query.from) : new Date();
    const limit = req.query.limit === undefined ? 5 : Number(req.query.limit);
    if (!req.query.service) throw fail('service query parameter is required');
    if (Number.isNaN(from.getTime())) throw fail('from must be a valid date');
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw fail('limit must be between 1 and 50');
    const service = text(req.query.service, 'service');
    await assertServiceActive(service);
    res.json(await recommendSlots(service, from, limit));
  } catch (error) {
    next(error);
  }
});

router.post('/tokens', requireAuth, async (req, res, next) => {
  try {
    const body = req.body || {};
    const service = text(body.service, 'service');
    const customerName = body.customerName === undefined ? '' : text(body.customerName, 'customerName', 100, false);
    const counterId = body.counterId;
    if (counterId && !validId(counterId)) throw fail('Invalid counterId');
    await assertServiceActive(service);
    const token = await createToken({
      service,
      customerName,
      counterId,
      userId: req.user._id,
    });
    const estimate = await estimateWait(
      await Counter.findById(token.counterId).lean(),
      token.service,
    );
    const waiting = await Token.find({
      counterId: token.counterId,
      status: 'waiting',
    }).select('_id createdAt status').lean();
    const queuePosition = getPositionInQueue(waiting, token._id);
    const counter = await Counter.findById(token.counterId).select('name code').lean();
    res.status(201).json({
      ...token.toObject(),
      ...estimate,
      counter: { name: counter.name, code: counter.code },
      queuePosition,
    });
  } catch (error) {
    next(error);
  }
});

router.get('/public/tickets/:code', publicReadLimiter, async (req, res, next) => {
  try {
    const token = await Token.findOne({ publicCode: req.params.code })
      .populate('counterId', 'name code capacity avgServiceMinutes')
      .lean();
    if (token) {
      const live = (await attachLiveQueueMetrics([token]))[0];
      const counter = token.counterId;
      res.json({
        type: 'token',
        publicCode: token.publicCode,
        tokenNumber: token.tokenNumber,
        service: token.service,
        status: token.status,
        createdAt: token.createdAt,
        counter: counter ? { name: counter.name, code: counter.code } : null,
        waitMinutes: live.waitMinutes,
        queuePosition: live.queuePosition,
      });
      return;
    }

    const appointment = await Appointment.findOne({ publicCode: req.params.code })
      .populate('counterId', 'name code')
      .lean();
    if (!appointment) throw fail('Ticket not found', 404);
    res.json({
      type: 'appointment',
      publicCode: appointment.publicCode,
      service: appointment.service,
      scheduledAt: appointment.scheduledAt,
      status: appointment.status,
      counter: appointment.counterId
        ? { name: appointment.counterId.name, code: appointment.counterId.code }
        : null,
    });
  } catch (error) {
    next(error);
  }
});

router.get('/me/tokens', requireAuth, async (req, res, next) => {
  try {
    const tokens = await Token.find({ userId: req.user._id })
      .populate('counterId', 'name code capacity avgServiceMinutes')
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    res.json(await attachLiveQueueMetrics(tokens));
  } catch (error) {
    next(error);
  }
});

router.get('/me/appointments', requireAuth, async (req, res, next) => {
  try {
    const appointments = await Appointment.find({ userId: req.user._id })
      .populate('counterId', 'name code')
      .sort({ scheduledAt: -1 })
      .limit(50)
      .lean();
    res.json(appointments);
  } catch (error) {
    next(error);
  }
});

router.get('/admin/tokens', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.status) {
      if (!tokenStatuses.includes(req.query.status)) {
        throw fail('Invalid token status');
      }
      filter.status = req.query.status;
    }
    if (req.query.code) filter.publicCode = text(req.query.code, 'code', 100);
    if (req.query.service) filter.service = text(req.query.service, 'service');
    if (req.query.counterId) {
      if (!validId(req.query.counterId)) throw fail('Invalid counterId');
      filter.counterId = req.query.counterId;
    }
    if (req.query.from || req.query.to) {
      const from = req.query.from ? new Date(req.query.from) : new Date(0);
      const to = req.query.to ? new Date(req.query.to) : new Date();
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
        throw fail('from and to must be valid dates with from before to');
      }
      filter.createdAt = { $gte: from, $lt: to };
    }
    const { page, limit, skip } = pageOptions(req.query);
    const [tokens, total] = await Promise.all([
      Token.find(filter)
      .populate('counterId', 'name code')
      .populate('userId', 'name email')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
      Token.countDocuments(filter),
    ]);
    setPaginationHeaders(res, page, limit, total);
    res.json(tokens);
  } catch (error) {
    next(error);
  }
});

router.get('/board', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const filter = {
      status: { $in: ['waiting', 'serving'] },
    };
    if (req.query.counterId) {
      if (!validId(req.query.counterId)) throw fail('Invalid counterId');
      filter.counterId = req.query.counterId;
    }
    const rawTokens = await Token.find(filter).populate('counterId', 'name code capacity avgServiceMinutes')
      .sort({ createdAt: 1 }).lean();
    const tokens = await attachLiveQueueMetrics(rawTokens);
    const board = new Map();
    for (const token of tokens) {
      const counter = token.counterId;
      if (!counter) continue;
      const key = counter._id.toString();
      if (!board.has(key)) {
        board.set(key, { counter, serving: [], waiting: [] });
      }
      board.get(key)[token.status].push(token);
    }
    res.json([...board.values()]);
  } catch (error) {
    next(error);
  }
});

async function publicDisplay(req, res, next) {
  try {
    const filter = {
      status: { $in: ['waiting', 'serving'] },
    };
    if (req.query.counterId) {
      if (!validId(req.query.counterId)) throw fail('Invalid counterId');
      filter.counterId = req.query.counterId;
    }
    const rawTokens = await Token.find(filter)
      .select('counterId tokenNumber service status createdAt startedAt')
      .populate('counterId', 'name code capacity avgServiceMinutes')
      .sort({ createdAt: 1 })
      .lean();
    const tokens = await attachLiveQueueMetrics(rawTokens);
    const board = new Map();
    for (const token of tokens) {
      if (!token.counterId) continue;
      const key = String(token.counterId._id);
      if (!board.has(key)) {
        board.set(key, {
          counter: { name: token.counterId.name, code: token.counterId.code },
          serving: [],
          waiting: [],
        });
      }
      const { tokenNumber, service, status, queuePosition, waitMinutes } = token;
      board.get(key)[status].push({ tokenNumber, service, status, queuePosition, waitMinutes });
    }
    res.json({ updatedAt: new Date(), counters: [...board.values()] });
  } catch (error) {
    next(error);
  }
}

router.get('/display', publicReadLimiter, publicDisplay);
router.get('/public/display', publicReadLimiter, publicDisplay);

router.patch('/tokens/:id/status', requireAuth, requireStaff, async (req, res, next) => {
  try {
    if (!validId(req.params.id)) throw fail('Invalid token id');
    const { status } = req.body || {};
    if (!['serving', 'completed', 'no_show', 'cancelled'].includes(status)) {
      throw fail('status must be serving, completed, no_show, or cancelled');
    }
    const token = await Token.findById(req.params.id);
    if (!token) throw fail('Token not found', 404);
    const transitions = {
      waiting: ['serving', 'no_show', 'cancelled'],
      serving: ['completed', 'cancelled'],
    };
    if (!transitions[token.status] || !transitions[token.status].includes(status)) {
      throw fail(`Cannot change token from ${token.status} to ${status}`, 409);
    }
    const now = new Date();
    const updates = { status };
    if (status === 'serving') updates.startedAt = now;
    if (status === 'completed') updates.completedAt = now;
    const updated = await Token.findOneAndUpdate(
      { _id: token._id, status: token.status },
      updates,
      { new: true, runValidators: true },
    );
    if (!updated) throw fail('Token status changed; reload and retry', 409);
    const publicCodes = [token.publicCode];
    if (token.appointmentId) {
      const appointmentStatus = {
        serving: 'checked_in',
        completed: 'completed',
        no_show: 'no_show',
        cancelled: 'cancelled',
      }[status];
      if (appointmentStatus) {
        const appointment = await Appointment.findOneAndUpdate(
          { _id: token.appointmentId, status: { $in: activeAppointmentStatuses } },
          { status: appointmentStatus },
        );
        if (appointment) publicCodes.push(appointment.publicCode);
        if (appointment && ['completed', 'no_show', 'cancelled'].includes(appointmentStatus)) {
          await releaseAppointmentCapacity(appointment);
        }
      }
    }
    publishBoardUpdate({
      type: 'token.updated',
      counterId: token.counterId.toString(),
      userId: token.userId && token.userId.toString(),
      publicCodes,
    });
    res.json(updated);
  } catch (error) {
    next(error);
  }
});

router.post('/tokens/:id/cancel', requireAuth, async (req, res, next) => {
  try {
    if (!validId(req.params.id)) throw fail('Invalid token id');
    const ownedToken = await Token.findOne({ _id: req.params.id, userId: req.user._id });
    if (!ownedToken) throw fail('Token not found', 404);
    if (ownedToken.status !== 'waiting') {
      throw fail('Only waiting tokens can be cancelled by their owner', 409);
    }
    const token = await Token.findOneAndUpdate(
      { _id: ownedToken._id, userId: req.user._id, status: 'waiting' },
      { status: 'cancelled' },
      { new: true, runValidators: true },
    );
    if (!token) throw fail('Token status changed; reload and retry', 409);
    const publicCodes = [token.publicCode];
    if (token.appointmentId) {
      const appointment = await Appointment.findOneAndUpdate(
        { _id: token.appointmentId, status: { $in: activeAppointmentStatuses } },
        { status: 'cancelled' },
        { new: true },
      );
      if (appointment) {
        publicCodes.push(appointment.publicCode);
        await releaseAppointmentCapacity(appointment);
      }
    }
    publishBoardUpdate({
      type: 'token.cancelled',
      counterId: token.counterId.toString(),
      userId: token.userId.toString(),
      publicCodes,
    });
    res.json(token);
  } catch (error) {
    next(error);
  }
});

router.get('/appointments', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.status) {
      if (!appointmentStatuses.includes(req.query.status)) {
        throw fail('Invalid appointment status');
      }
      filter.status = req.query.status;
    } else {
      filter.status = { $in: activeAppointmentStatuses };
    }
    if (req.query.from || !req.query.status || req.query.status === 'booked') {
      const from = req.query.from ? new Date(req.query.from) : new Date();
      if (Number.isNaN(from.getTime())) throw fail('from must be a valid date');
      filter.scheduledAt = { $gte: from };
    }
    if (req.query.to) {
      const to = new Date(req.query.to);
      if (Number.isNaN(to.getTime())) throw fail('to must be a valid date');
      filter.scheduledAt = { ...filter.scheduledAt, $lt: to };
    }
    if (req.query.counterId) {
      if (!validId(req.query.counterId)) throw fail('Invalid counterId');
      filter.counterId = req.query.counterId;
    }
    if (req.query.service) filter.service = text(req.query.service, 'service');
    const { page, limit, skip } = pageOptions(req.query, 50);
    const [appointments, total] = await Promise.all([
      Appointment.find(filter)
      .populate('counterId', 'name code')
      .populate('userId', 'name email')
      .sort({ scheduledAt: 1 })
      .skip(skip)
      .limit(limit)
      .lean(),
      Appointment.countDocuments(filter),
    ]);
    setPaginationHeaders(res, page, limit, total);
    res.json(appointments);
  } catch (error) {
    next(error);
  }
});

router.post('/appointments', requireAuth, async (req, res, next) => {
  try {
    const body = req.body || {};
    const service = text(body.service, 'service');
    const customerName = text(body.customerName, 'customerName');
    const date = new Date(body.scheduledAt);
    const counterId = body.counterId;
    if (Number.isNaN(date.getTime())) throw fail('scheduledAt must be a valid date');
    const now = new Date();
    if (date <= now || date > new Date(now.getTime() + 90 * 86400000)) {
      throw fail('scheduledAt must be within the next 90 days');
    }
    await assertServiceActive(service);

    let counter;
    if (counterId) {
      if (!validId(counterId)) throw fail('Invalid counterId');
      counter = await Counter.findOne({ _id: counterId, isActive: true });
      if (!counter) throw fail('Active counter not found', 404);
      if (counter.services.length && !counter.services.includes(service)) {
        throw fail('Counter does not support this service');
      }
      if (!isSlotAllowed(counter, date, getTimeZone())) {
        throw fail("scheduledAt is outside this counter's operating schedule");
      }
    } else {
      const choices = await Counter.find({
        isActive: true,
        $or: [{ services: service }, { services: { $size: 0 } }],
      }).lean();
      const queues = await Promise.all(choices.filter((candidate) => (
        isSlotAllowed(candidate, date, getTimeZone())
      )).map(async (candidate) => {
        const duration = candidate.slotDurationMinutes || 30;
        const slotStart = slotStartAt(date, duration, candidate.operatingHours, getTimeZone());
        const [appointmentCount, reservation] = await Promise.all([
          Appointment.countDocuments({
            counterId: candidate._id,
            scheduledAt: {
              $gte: slotStart,
              $lt: new Date(slotStart.getTime() + duration * 60000),
            },
            status: { $in: activeAppointmentStatuses },
          }),
          SlotReservation.findOne({ counterId: candidate._id, slotStart }).select('count').lean(),
        ]);
        const reserved = Math.max(appointmentCount, reservation ? reservation.count : 0);
        return {
          candidate,
          reserved,
          wait: (await estimateWait(candidate, service, new Date())).waitMinutes,
        };
      }));
      queues.sort((a, b) => a.wait - b.wait);
      const available = queues.find((choice) => choice.reserved < choice.candidate.capacity);
      counter = available ? available.candidate : null;
      if (!counter) throw fail('No available counter supports this service', 409);
    }

    const slotDurationMinutes = counter.slotDurationMinutes || 30;
    const reservationSlotStart = await reserveCapacity(
      counter._id,
      date,
      counter.capacity,
      slotDurationMinutes,
      counter.operatingHours,
      getTimeZone(),
    );
    let appointment;
    try {
      appointment = await Appointment.create({
        counterId: counter._id,
        service,
        customerName,
        userId: req.user._id,
        scheduledAt: date,
        slotDurationMinutes,
        reservationSlotStart,
      });
    } catch (error) {
      await releaseCapacity(
        counter._id,
        date,
        slotDurationMinutes,
        counter.operatingHours,
        reservationSlotStart,
      );
      throw error;
    }
    publishBoardUpdate({
      type: 'appointment.created',
      counterId: counter._id.toString(),
      userId: req.user._id.toString(),
      publicCode: appointment.publicCode,
    });
    const confirmed = await Appointment.findById(appointment._id)
      .populate('counterId', 'name code')
      .lean();
    res.status(201).json({
      ...confirmed,
      counter: confirmed.counterId
        ? { name: confirmed.counterId.name, code: confirmed.counterId.code }
        : null,
    });
  } catch (error) {
    next(error);
  }
});

router.post('/appointments/:id/cancel', requireAuth, async (req, res, next) => {
  try {
    if (!validId(req.params.id)) throw fail('Invalid appointment id');
    const filter = { _id: req.params.id, status: { $in: ['booked', 'checked_in'] } };
    if (!['admin', 'staff'].includes(req.user.role)) filter.userId = req.user._id;
    const appointment = await Appointment.findOneAndUpdate(filter, { status: 'cancelled' }, { new: true });
    if (!appointment) throw fail('Appointment cannot be cancelled', 409);
    const publicCodes = [appointment.publicCode];
    if (appointment.tokenId) {
      const token = await Token.findOneAndUpdate(
        { _id: appointment.tokenId, status: { $in: ['waiting', 'serving'] } },
        { status: 'cancelled' },
        { new: true },
      );
      if (token) publicCodes.push(token.publicCode);
    }
    await releaseAppointmentCapacity(appointment);
    publishBoardUpdate({
      type: 'appointment.cancelled',
      counterId: appointment.counterId.toString(),
      userId: appointment.userId && appointment.userId.toString(),
      publicCodes,
    });
    res.json(appointment);
  } catch (error) {
    next(error);
  }
});

router.post('/appointments/:id/check-in', requireAuth, requireStaff, async (req, res, next) => {
  try {
    if (!validId(req.params.id)) throw fail('Invalid appointment id');
    const appointment = await Appointment.findOneAndUpdate(
      { _id: req.params.id, status: 'booked' },
      { status: 'checking_in' },
      { new: true },
    );
    if (!appointment) throw fail('Appointment not found', 404);
    let token;
    try {
      token = await createToken({
        service: appointment.service,
        customerName: appointment.customerName,
        counterId: appointment.counterId,
        appointmentId: appointment._id,
        userId: appointment.userId,
        notify: false,
      });
      appointment.status = 'checked_in';
      appointment.tokenId = token._id;
      await appointment.save();
    } catch (error) {
      await Appointment.updateOne({ _id: appointment._id, status: 'checking_in' }, { status: 'booked' });
      if (token) await Token.deleteOne({ _id: token._id });
      throw error;
    }
    publishBoardUpdate({
      type: 'appointment.checked_in',
      counterId: appointment.counterId.toString(),
      userId: appointment.userId && appointment.userId.toString(),
      publicCodes: [appointment.publicCode, token.publicCode],
    });
    res.status(201).json({ appointment, token });
  } catch (error) {
    next(error);
  }
});

router.post('/appointments/:id/no-show', requireAuth, requireStaff, async (req, res, next) => {
  try {
    if (!validId(req.params.id)) throw fail('Invalid appointment id');
    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) throw fail('Appointment not found', 404);
    if (appointment.status !== 'booked') {
      throw fail(`Appointment is ${appointment.status}`, 409);
    }
    if (appointment.scheduledAt > new Date()) {
      throw fail('An appointment cannot be marked no-show before its scheduled time', 409);
    }
    const updated = await Appointment.findOneAndUpdate(
      { _id: appointment._id, status: 'booked' },
      { status: 'no_show' },
      { new: true },
    );
    if (!updated) throw fail('Appointment status changed; reload and retry', 409);
    const publicCodes = [appointment.publicCode];
    if (appointment.tokenId) {
      const token = await Token.findOneAndUpdate(
        { _id: appointment.tokenId, status: 'waiting' },
        { status: 'no_show' },
      );
      if (token) publicCodes.push(token.publicCode);
    }
    await releaseAppointmentCapacity(appointment);
    publishBoardUpdate({
      type: 'appointment.no_show',
      counterId: appointment.counterId.toString(),
      userId: appointment.userId && appointment.userId.toString(),
      publicCodes,
    });
    res.json(updated);
  } catch (error) {
    next(error);
  }
});

router.post('/appointments/:id/complete', requireAuth, requireStaff, async (req, res, next) => {
  try {
    if (!validId(req.params.id)) throw fail('Invalid appointment id');
    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) throw fail('Appointment not found', 404);
    if (!['booked', 'checked_in'].includes(appointment.status)) {
      throw fail(`Appointment is ${appointment.status}`, 409);
    }
    if (appointment.status === 'booked' && appointment.scheduledAt > new Date()) {
      throw fail('An appointment cannot be completed before its scheduled time', 409);
    }

    const updated = await Appointment.findOneAndUpdate(
      { _id: appointment._id, status: appointment.status },
      { status: 'completed' },
      { new: true },
    );
    if (!updated) throw fail('Appointment status changed; reload and retry', 409);
    const publicCodes = [appointment.publicCode];
    if (appointment.tokenId) {
      const token = await Token.findOne({
        _id: appointment.tokenId,
        status: { $in: ['waiting', 'serving'] },
      });
      if (token) {
        const now = new Date();
        token.status = 'completed';
        token.completedAt = now;
        if (!token.startedAt) token.startedAt = now;
        await token.save();
        publicCodes.push(token.publicCode);
      }
    }
    await releaseAppointmentCapacity(appointment);
    publishBoardUpdate({
      type: 'appointment.completed',
      counterId: appointment.counterId.toString(),
      userId: appointment.userId && appointment.userId.toString(),
      publicCodes,
    });
    res.json(updated);
  } catch (error) {
    next(error);
  }
});

router.get('/analytics', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const to = req.query.to ? new Date(req.query.to) : new Date();
    const from = req.query.from ? new Date(req.query.from) : new Date(to.getTime() - 7 * 86400000);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
      throw fail('from and to must be valid dates with from before to');
    }
    if (to - from > 366 * 86400000) throw fail('Analytics date range cannot exceed 366 days');
    const match = { createdAt: { $gte: from, $lt: to } };
    if (req.query.status) {
      if (!tokenStatuses.includes(req.query.status)) throw fail('Invalid token status');
      match.status = req.query.status;
    }
    if (req.query.service) match.service = text(req.query.service, 'service');
    if (req.query.counterId) {
      if (!validId(req.query.counterId)) throw fail('Invalid counterId');
      match.counterId = req.query.counterId;
    }
    const timeZone = require('../services/time').getTimeZone();
    const [totals] = await Token.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          completed: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
          noShows: { $sum: { $cond: [{ $eq: ['$status', 'no_show'] }, 1, 0] } },
          averageServiceMs: {
            $avg: {
              $cond: [
                { $and: [{ $eq: ['$status', 'completed'] }, { $ne: ['$startedAt', null] }] },
                { $subtract: ['$completedAt', '$startedAt'] },
                null,
              ],
            },
          },
        },
      },
    ]);
    const byCounter = await Token.aggregate([
      { $match: match },
      {
        $group: {
          _id: '$counterId',
          total: { $sum: 1 },
          completed: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
          noShows: { $sum: { $cond: [{ $eq: ['$status', 'no_show'] }, 1, 0] } },
        },
      },
      { $lookup: { from: 'counters', localField: '_id', foreignField: '_id', as: 'counter' } },
      { $unwind: { path: '$counter', preserveNullAndEmptyArrays: true } },
      { $project: { counterId: '$_id', counterName: '$counter.name', total: 1, completed: 1, noShows: 1 } },
    ]);
    const hourly = await Token.aggregate([
      { $match: match },
      { $group: { _id: { $hour: { date: '$createdAt', timezone: timeZone } }, tokens: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]);
    const total = totals ? totals.total : 0;
    res.json({
      from,
      to,
      timeZone,
      totalTokens: total,
      completedTokens: totals ? totals.completed : 0,
      noShows: totals ? totals.noShows : 0,
      noShowRate: total ? totals.noShows / total : 0,
      averageServiceMinutes: totals && totals.averageServiceMs
        ? totals.averageServiceMs / 60000
        : 0,
      byCounter,
      hourly,
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
