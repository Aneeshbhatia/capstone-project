const test = require('node:test');
const assert = require('node:assert/strict');
const Appointment = require('../src/models/Appointment');
const Counter = require('../src/models/Counter');
const Token = require('../src/models/Token');
const User = require('../src/models/User');
const { createSessionToken } = require('../src/services/auth');
const { publishBoardUpdate, setSocketServer } = require('../src/services/live-board');

function fakeIo() {
  const handlers = {};
  const emitted = [];
  return {
    handlers,
    emitted,
    middleware: null,
    use(handler) { this.middleware = handler; },
    on(name, handler) { handlers[name] = handler; },
    to(rooms) {
      return {
        emit(event, payload) { emitted.push({ rooms, event, payload }); },
      };
    },
    in() { return { disconnectSockets() {} }; },
  };
}

function fakeSocket(auth = {}) {
  const listeners = {};
  const joins = [];
  const leaves = [];
  return {
    handshake: { auth, headers: {} },
    data: {},
    listeners,
    joins,
    leaves,
    join(room) { joins.push(room); },
    leave(room) { leaves.push(room); },
    on(name, handler) { listeners[name] = handler; },
    disconnect() {},
  };
}

test('unauthenticated sockets can subscribe only to one verified public ticket room', async () => {
  const previousTokenExists = Token.exists;
  const previousAppointmentExists = Appointment.exists;
  const io = fakeIo();
  const publicCode = '11111111-2222-4333-8444-555555555555';
  Token.exists = async ({ publicCode: code }) => code === publicCode;
  Appointment.exists = async () => false;
  setSocketServer(io);

  try {
    const socket = fakeSocket();
    let middlewareError;
    await new Promise((resolve) => io.middleware(socket, (error) => {
      middlewareError = error;
      resolve();
    }));
    assert.equal(middlewareError, undefined);
    io.handlers.connection(socket);

    let acknowledgement;
    await socket.listeners['ticket:subscribe'](publicCode, (result) => { acknowledgement = result; });
    assert.deepEqual(acknowledgement, { subscribed: true });
    assert.deepEqual(socket.joins, [`ticket:${publicCode}`]);

    await socket.listeners['ticket:subscribe']('22222222-2222-4333-8444-555555555555', (result) => {
      acknowledgement = result;
    });
    assert.equal(acknowledgement.error, 'Ticket subscription limit reached');
  } finally {
    Token.exists = previousTokenExists;
    Appointment.exists = previousAppointmentExists;
  }
});

test('authenticated staff sockets join scoped staff rooms; invalid credentials are denied', async () => {
  const previousSecret = process.env.JWT_SECRET;
  const previousFindById = User.findById;
  const previousCounterFind = Counter.find;
  const secret = 'socket-test-secret-with-at-least-thirty-two-characters';
  const userId = '507f1f77bcf86cd799439011';
  process.env.JWT_SECRET = secret;
  User.findById = () => ({
    select() { return this; },
    lean: async () => ({
      _id: userId,
      role: 'staff',
      isActive: true,
      sessionVersion: 0,
    }),
  });
  Counter.find = () => ({
    select() { return this; },
    lean: async () => [],
  });
  const io = fakeIo();
  setSocketServer(io);

  try {
    const token = createSessionToken({ _id: userId }, secret);
    const socket = fakeSocket({ token });
    await new Promise((resolve, reject) => io.middleware(socket, (error) => {
      if (error) reject(error);
      else resolve();
    }));
    io.handlers.connection(socket);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(socket.joins.includes(`user:${userId}`));
    assert.ok(socket.joins.includes('staff'));

    let denied;
    await new Promise((resolve) => io.middleware(fakeSocket({ token: 'invalid' }), (error) => {
      denied = error;
      resolve();
    }));
    assert.match(denied.message, /Authentication required/);

    publishBoardUpdate({
      type: 'token.created',
      counterId: 'counter-1',
      userId,
      publicCode: '11111111-2222-4333-8444-555555555555',
    });
    assert.deepEqual(io.emitted.map((item) => item.rooms), [
      ['staff', 'admin', 'counter:counter-1', `user:${userId}`],
      'ticket:11111111-2222-4333-8444-555555555555',
    ]);
  } finally {
    User.findById = previousFindById;
    Counter.find = previousCounterFind;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});
