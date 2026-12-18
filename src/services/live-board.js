let io;

function setSocketServer(socketServer) {
  io = socketServer;
  const mongoose = require('mongoose');
  const User = require('../models/User');
  const Counter = require('../models/Counter');
  const { verifySessionToken } = require('./auth');

  io.use(async (socket, next) => {
    try {
      const token = (socket.handshake.auth && socket.handshake.auth.token)
        || (socket.handshake.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (!token) {
        socket.data.user = null;
        return next();
      }
      const claims = verifySessionToken(token, process.env.JWT_SECRET);
      if (!claims || !mongoose.Types.ObjectId.isValid(claims.userId)) {
        return next(new Error('Authentication required'));
      }
      const user = await User.findById(claims.userId)
        .select('name email role isActive sessionVersion')
        .select('+sessionVersion')
        .lean();
      if (!user || user.isActive === false || (user.sessionVersion || 0) !== claims.sessionVersion) {
        return next(new Error('Authentication required'));
      }
      socket.data.user = user;
      return next();
    } catch (error) {
      return next(new Error('Authentication required'));
    }
  });
  io.on('connection', (socket) => {
    const user = socket.data.user;
    if (user) {
      socket.join(`user:${user._id}`);
      if (['admin', 'staff'].includes(user.role)) {
        socket.join('staff');
        Counter.find({ isActive: true }).select('_id').lean()
          .then((counters) => counters.forEach((counter) => socket.join(`counter:${counter._id}`)))
          .catch(() => socket.disconnect(true));
      }
      if (user.role === 'admin') socket.join('admin');
    }

    socket.data.ticketRooms = new Set();
    socket.on('ticket:subscribe', async (publicCode, acknowledge) => {
      const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
      if (typeof publicCode !== 'string' || !/^[a-f\d-]{36}$/i.test(publicCode)) {
        respond({ error: 'Invalid ticket code' });
        return;
      }
      const roomLimit = socket.data.user ? 20 : 1;
      if (socket.data.ticketRooms.size >= roomLimit && !socket.data.ticketRooms.has(publicCode)) {
        respond({ error: 'Ticket subscription limit reached' });
        return;
      }
      try {
        const Token = require('../models/Token');
        const Appointment = require('../models/Appointment');
        const exists = await Promise.all([
          Token.exists({ publicCode }),
          Appointment.exists({ publicCode }),
        ]);
        if (!exists.some(Boolean)) {
          respond({ error: 'Ticket not found' });
          return;
        }
        socket.join(`ticket:${publicCode}`);
        socket.data.ticketRooms.add(publicCode);
        respond({ subscribed: true });
      } catch {
        respond({ error: 'Unable to subscribe to ticket updates' });
      }
    });
    socket.on('ticket:unsubscribe', (publicCode, acknowledge) => {
      const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
      if (typeof publicCode !== 'string' || !socket.data.ticketRooms.has(publicCode)) {
        respond({ error: 'Ticket subscription not found' });
        return;
      }
      socket.leave(`ticket:${publicCode}`);
      socket.data.ticketRooms.delete(publicCode);
      respond({ subscribed: false });
    });
  });
}

function publishBoardUpdate(payload) {
  if (!io || !payload || !payload.counterId) return;
  const rooms = ['staff', 'admin', `counter:${payload.counterId}`];
  if (payload.userId) rooms.push(`user:${payload.userId}`);
  io.to(rooms).emit('queue:updated', {
    type: payload.type,
    counterId: payload.counterId,
  });
  const publicCodes = [...new Set([...(payload.publicCodes || []), payload.publicCode].filter(Boolean))];
  publicCodes.forEach((publicCode) => {
    io.to(`ticket:${publicCode}`).emit('queue:updated', {
      type: payload.type,
      counterId: payload.counterId,
      publicCode,
    });
  });
}

function publishAdminUpdate(payload) {
  if (!io || !payload) return;
  io.to(['staff', 'admin']).emit('queue:updated', payload);
}

function revokeUserSockets(userId) {
  if (io) io.in(`user:${userId}`).disconnectSockets(true);
}

module.exports = {
  publishAdminUpdate,
  publishBoardUpdate,
  revokeUserSockets,
  setSocketServer,
};
