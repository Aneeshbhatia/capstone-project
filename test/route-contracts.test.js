const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const Appointment = require('../src/models/Appointment');
const Counter = require('../src/models/Counter');
const Service = require('../src/models/Service');
const SlotReservation = require('../src/models/SlotReservation');
const Token = require('../src/models/Token');
const User = require('../src/models/User');
const createApp = require('../src/app');
const { createSessionToken } = require('../src/services/auth');
const { setSocketServer } = require('../src/services/live-board');
const { dateKey, zonedDateTime } = require('../src/services/time');

const SECRET = 'route-contract-test-secret-with-at-least-thirty-two-characters';

function override(target, key, value) {
  const previous = target[key];
  target[key] = value;
  return () => { target[key] = previous; };
}

async function withServer(run) {
  const server = http.createServer(createApp());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

function authHeader(token) {
  return { Authorization: `Bearer ${token}` };
}

function authUserMock(getUser) {
  return (id) => ({
    select() { return this; },
    lean: async () => {
      const user = getUser();
      return user && String(user._id) === String(id) ? { ...user } : null;
    },
  });
}

test('auth routes register, login, resolve the session, logout, and revoke prior tokens', async () => {
  const restorers = [];
  const oldSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = SECRET;
  let user = null;
  const userId = '507f1f77bcf86cd799439011';
  restorers.push(override(User, 'create', async (data) => {
    user = { _id: userId, sessionVersion: 0, isActive: true, ...data };
    return { ...user };
  }));
  restorers.push(override(User, 'findOne', () => ({
    select() { return user ? { ...user } : null; },
  })));
  restorers.push(override(User, 'findById', authUserMock(() => user)));
  restorers.push(override(User, 'updateOne', async (filter, update) => {
    assert.equal(String(filter._id), userId);
    user.sessionVersion += update.$inc.sessionVersion;
    return { modifiedCount: 1 };
  }));

  try {
    await withServer(async (baseUrl) => {
      const register = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Student One',
          email: '  STUDENT@example.com ',
          password: 'correct-horse-battery',
        }),
      });
      assert.equal(register.status, 201);
      const registered = await register.json();
      assert.deepEqual(registered.user, {
        id: userId,
        name: 'Student One',
        email: 'student@example.com',
        role: 'student',
      });
      assert.notEqual(user.passwordHash, 'correct-horse-battery');

      const login = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'STUDENT@example.com',
          password: 'correct-horse-battery',
        }),
      });
      assert.equal(login.status, 200);
      const loggedIn = await login.json();
      const me = await fetch(`${baseUrl}/api/auth/me`, {
        headers: authHeader(loggedIn.token),
      });
      assert.equal(me.status, 200);
      assert.deepEqual((await me.json()).user, registered.user);

      for (let attempt = 0; attempt < 21; attempt += 1) {
        const repeatedLogin = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'student@example.com',
            password: 'correct-horse-battery',
          }),
        });
        assert.equal(repeatedLogin.status, 200);
      }

      const logout = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: authHeader(loggedIn.token),
      });
      assert.equal(logout.status, 204);
      const revoked = await fetch(`${baseUrl}/api/auth/me`, {
        headers: authHeader(loggedIn.token),
      });
      assert.equal(revoked.status, 401);
      assert.equal(user.sessionVersion, 1);
    });
  } finally {
    restorers.reverse().forEach((restore) => restore());
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
  }
});

test('service CRUD enforces admin access and validates input at the route boundary', async () => {
  const restorers = [];
  const oldSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = SECRET;
  const userId = '507f1f77bcf86cd799439012';
  const serviceId = '507f1f77bcf86cd799439013';
  let role = 'staff';
  let service = null;
  let createCalls = 0;
  let updateCalls = 0;
  const getUser = () => ({
    _id: userId,
    name: 'Operator',
    email: 'operator@example.com',
    role,
    isActive: true,
    sessionVersion: 0,
  });
  restorers.push(override(User, 'findById', authUserMock(getUser)));
  restorers.push(override(Service, 'create', async (data) => {
    createCalls += 1;
    service = { _id: serviceId, ...data, isActive: true };
    return { ...service };
  }));
  restorers.push(override(Service, 'findByIdAndUpdate', async (id, updates) => {
    updateCalls += 1;
    if (String(id) !== serviceId || !service) return null;
    service = { ...service, ...updates };
    return { ...service };
  }));
  const token = () => createSessionToken(getUser(), SECRET);

  try {
    await withServer(async (baseUrl) => {
      const post = (body, bearer = token()) => fetch(`${baseUrl}/api/services`, {
        method: 'POST',
        headers: { ...authHeader(bearer), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      let response = await post({ name: 'Passport Services' });
      assert.equal(response.status, 403);
      assert.equal(createCalls, 0);

      role = 'admin';
      response = await post({ name: '   ' });
      assert.equal(response.status, 400);
      assert.equal(createCalls, 0);
      response = await post({ name: 'Passport Services' });
      assert.equal(response.status, 201);
      assert.equal((await response.json()).name, 'Passport Services');
      assert.equal(createCalls, 1);

      response = await fetch(`${baseUrl}/api/services/${serviceId}`, {
        method: 'PATCH',
        headers: { ...authHeader(token()), 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: 'false' }),
      });
      assert.equal(response.status, 400);
      assert.equal(updateCalls, 0);

      response = await fetch(`${baseUrl}/api/services/${serviceId}`, {
        method: 'PATCH',
        headers: { ...authHeader(token()), 'Content-Type': 'application/json' },
        body: JSON.stringify({ description: 'Renewal support' }),
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).description, 'Renewal support');

      response = await fetch(`${baseUrl}/api/services/${serviceId}`, {
        method: 'DELETE',
        headers: authHeader(token()),
      });
      assert.equal(response.status, 200);
      assert.equal(service.isActive, false);
      assert.equal(updateCalls, 2);
    });
  } finally {
    restorers.reverse().forEach((restore) => restore());
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
  }
});

test('staff credential and access changes revoke connected sockets after persistence', async () => {
  const restorers = [];
  const oldSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = SECRET;
  const adminId = '507f1f77bcf86cd799439031';
  const staffId = '507f1f77bcf86cd799439032';
  const admin = {
    _id: adminId,
    name: 'Admin',
    email: 'admin@example.com',
    role: 'admin',
    isActive: true,
    sessionVersion: 0,
  };
  const order = [];
  const revokedRooms = [];
  const staff = {
    _id: staffId,
    name: 'Staff',
    email: 'staff@example.com',
    role: 'staff',
    isActive: true,
    sessionVersion: 0,
    select() { return this; },
    async save() { order.push('save'); },
  };
  restorers.push(override(User, 'findById', authUserMock(() => admin)));
  restorers.push(override(User, 'findOne', () => ({
    select() { return staff; },
  })));
  restorers.push(override(User, 'findOneAndUpdate', async (filter, update) => {
    assert.equal(String(filter._id), staffId);
    order.push('delete');
    staff.isActive = update.isActive;
    staff.sessionVersion += update.$inc.sessionVersion;
    return staff;
  }));
  setSocketServer({
    use() {},
    on() {},
    to() { return { emit() {} }; },
    in(room) {
      return {
        disconnectSockets(force) {
          order.push('revoke');
          revokedRooms.push({ room, force });
        },
      };
    },
  });
  const token = createSessionToken(admin, SECRET);

  try {
    await withServer(async (baseUrl) => {
      const patchStaff = (body) => fetch(`${baseUrl}/api/staff/${staffId}`, {
        method: 'PATCH',
        headers: { ...authHeader(token), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      let response = await patchStaff({ name: 'Renamed Staff' });
      assert.equal(response.status, 200);
      assert.deepEqual(revokedRooms, []);

      for (const change of [
        { email: 'staff2@example.com' },
        { password: 'a-new-secure-password' },
        { isActive: false },
      ]) {
        const before = order.length;
        response = await patchStaff(change);
        assert.equal(response.status, 200);
        assert.deepEqual(order.slice(before), ['save', 'revoke']);
      }

      response = await fetch(`${baseUrl}/api/staff/${staffId}`, {
        method: 'DELETE',
        headers: authHeader(token),
      });
      assert.equal(response.status, 204);
      assert.deepEqual(order.slice(-2), ['delete', 'revoke']);
      assert.equal(revokedRooms.length, 4);
      assert.ok(revokedRooms.every(({ room, force }) => room === `user:${staffId}` && force === true));
    });
  } finally {
    restorers.reverse().forEach((restore) => restore());
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
  }
});

test('appointment routes align reservations, reject capacity conflicts, and release capacity on cancellation', async () => {
  const restorers = [];
  const oldSecret = process.env.JWT_SECRET;
  const oldTimezone = process.env.APP_TIMEZONE;
  process.env.JWT_SECRET = SECRET;
  process.env.APP_TIMEZONE = 'Asia/Kolkata';
  const userId = '507f1f77bcf86cd799439014';
  const counterId = '507f1f77bcf86cd799439015';
  const appointmentId = '507f1f77bcf86cd799439016';
  const user = {
    _id: userId,
    name: 'Student',
    email: 'student@example.com',
    role: 'student',
    isActive: true,
    sessionVersion: 0,
  };
  const token = createSessionToken(user, SECRET);
  const counter = {
    _id: counterId,
    name: 'Counter A',
    code: 'A',
    services: ['Passport'],
    capacity: 1,
    slotDurationMinutes: 60,
    avgServiceMinutes: 20,
    operatingHours: { start: '09:00', end: '17:00' },
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
  };
  const localDate = dateKey(new Date(Date.now() + 86400000), 'Asia/Kolkata');
  const misalignedAt = zonedDateTime(localDate, 10, 17, 'Asia/Kolkata');
  const expectedSlotStart = zonedDateTime(localDate, 10, 0, 'Asia/Kolkata');
  const scheduledAt = expectedSlotStart;
  let forceConflict = false;
  let createdAppointment = null;
  let reservationFilter = null;
  let cancelFilter = null;
  let releasedFilter = null;
  restorers.push(override(User, 'findById', authUserMock(() => user)));
  restorers.push(override(Service, 'findOne', () => ({
    select() { return this; },
    lean: async () => ({ name: 'Passport', isActive: true }),
  })));
  restorers.push(override(Counter, 'findOne', async () => counter));
  restorers.push(override(SlotReservation, 'findOne', async () => null));
  restorers.push(override(SlotReservation, 'create', async (data) => data));
  restorers.push(override(SlotReservation, 'findOneAndUpdate', async (filter) => {
    reservationFilter = filter;
    return forceConflict ? null : { ...filter, count: 1 };
  }));
  restorers.push(override(SlotReservation, 'updateOne', async (filter) => {
    releasedFilter = filter;
    return { modifiedCount: 1 };
  }));
  restorers.push(override(Appointment, 'countDocuments', async () => 0));
  restorers.push(override(Appointment, 'create', async (data) => {
    createdAppointment = {
      _id: appointmentId,
      publicCode: '11111111-2222-4333-8444-555555555555',
      status: 'booked',
      ...data,
    };
    return { ...createdAppointment };
  }));
  restorers.push(override(Appointment, 'findById', () => ({
    populate() { return this; },
    lean: async () => ({ ...createdAppointment, counterId: { name: counter.name, code: counter.code } }),
  })));
  restorers.push(override(Appointment, 'findOneAndUpdate', async (filter, update) => {
    cancelFilter = filter;
    if (String(filter.userId) !== userId) return null;
    return {
      _id: appointmentId,
      userId,
      counterId,
      scheduledAt,
      slotDurationMinutes: 60,
      reservationSlotStart: expectedSlotStart,
      publicCode: '11111111-2222-4333-8444-555555555555',
      status: update.status,
      tokenId: null,
    };
  }));

  try {
    await withServer(async (baseUrl) => {
      const booking = () => fetch(`${baseUrl}/api/appointments`, {
        method: 'POST',
        headers: { ...authHeader(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service: 'Passport',
          customerName: 'Student',
          scheduledAt: scheduledAt.toISOString(),
          counterId,
        }),
      });

      const misaligned = await fetch(`${baseUrl}/api/appointments`, {
        method: 'POST',
        headers: { ...authHeader(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service: 'Passport',
          customerName: 'Student',
          scheduledAt: misalignedAt.toISOString(),
          counterId,
        }),
      });
      assert.equal(misaligned.status, 400);
      assert.equal(reservationFilter, null);

      let response = await booking();
      assert.equal(response.status, 201, await response.clone().text());
      const booked = await response.json();
      assert.equal(new Date(booked.reservationSlotStart).getTime(), expectedSlotStart.getTime());
      assert.equal(reservationFilter.counterId, counterId);
      assert.equal(new Date(reservationFilter.slotStart).getTime(), expectedSlotStart.getTime());
      assert.equal(new Date(createdAppointment.scheduledAt).getTime(), scheduledAt.getTime());

      forceConflict = true;
      response = await booking();
      assert.equal(response.status, 409);

      forceConflict = false;
      response = await fetch(`${baseUrl}/api/appointments/${appointmentId}/cancel`, {
        method: 'POST',
        headers: authHeader(token),
      });
      assert.equal(response.status, 200);
      assert.equal(cancelFilter.userId, userId);
      assert.equal(releasedFilter.counterId, counterId);
      assert.equal(new Date(releasedFilter.slotStart).getTime(), expectedSlotStart.getTime());
    });
  } finally {
    restorers.reverse().forEach((restore) => restore());
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
    if (oldTimezone === undefined) delete process.env.APP_TIMEZONE;
    else process.env.APP_TIMEZONE = oldTimezone;
  }
});

test('recommendation route exposes fallback provenance and explanation', async () => {
  const restorers = [];
  const oldSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = SECRET;
  const service = `Fallback-${Date.now()}`;
  const counter = {
    _id: '507f1f77bcf86cd799439017',
    name: 'All-day Counter',
    code: 'ALL',
    isActive: true,
    services: [service],
    capacity: 2,
    avgServiceMinutes: 15,
    slotDurationMinutes: 30,
    operatingHours: { start: '00:00', end: '23:59' },
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
  };
  restorers.push(override(Counter, 'find', () => ({
    lean: async () => [counter],
  })));
  restorers.push(override(Token, 'aggregate', async () => []));
  restorers.push(override(Token, 'find', () => ({
    select() { return this; },
    lean: async () => [],
  })));
  restorers.push(override(Appointment, 'find', () => ({
    select() { return this; },
    lean: async () => [],
  })));
  restorers.push(override(SlotReservation, 'find', () => ({
    select() { return this; },
    lean: async () => [],
  })));
  const oldFetch = global.fetch;
  let catalogEntry = null;
  restorers.push(override(Service, 'findOne', () => ({
    select() { return this; },
    lean: async () => catalogEntry,
  })));
  global.fetch = (url, options) => (
    String(url).includes('/forecast')
      ? Promise.reject(new Error('forecast service unavailable'))
      : oldFetch(url, options)
  );

  try {
    await withServer(async (baseUrl) => {
      let response = await fetch(
        `${baseUrl}/api/recommendations?service=NotInCatalog&limit=2`,
      );
      assert.equal(response.status, 409);

      catalogEntry = { name: service, isActive: false };
      response = await fetch(
        `${baseUrl}/api/recommendations?service=${encodeURIComponent(service)}&limit=2`,
      );
      assert.equal(response.status, 409);

      catalogEntry = { name: service, isActive: true };
      response = await fetch(
        `${baseUrl}/api/recommendations?service=${encodeURIComponent(service)}&limit=2`,
      );
      assert.equal(response.status, 200);
      const recommendations = await response.json();
      assert.equal(recommendations.length, 2);
      assert.ok(recommendations.every((item) => item.forecastSource === 'fallback'));
      assert.ok(recommendations.every((item) => item.reason.includes('Historical fallback forecast')));
    });
  } finally {
    global.fetch = oldFetch;
    restorers.reverse().forEach((restore) => restore());
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
  }
});
