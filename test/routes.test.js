const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const Appointment = require('../src/models/Appointment');
const Counter = require('../src/models/Counter');
const Token = require('../src/models/Token');
const User = require('../src/models/User');
const createApp = require('../src/app');
const { createSessionToken } = require('../src/services/auth');
const { setSocketServer } = require('../src/services/live-board');

test('counter creation enforces role and operating schedule validation', async () => {
  const previousSecret = process.env.JWT_SECRET;
  const previousFindById = User.findById;
  const previousCounterFindById = Counter.findById;
  const previousCounterFindByIdAndUpdate = Counter.findByIdAndUpdate;
  const previousAppointmentExists = Appointment.exists;
  const previousCreate = Counter.create;
  const userId = '507f1f77bcf86cd799439011';
  let role = 'staff';
  let createCalls = 0;
  let updateCalls = 0;
  const emitted = [];
  process.env.JWT_SECRET = 'test-secret-with-more-than-thirty-two-characters';
  User.findById = () => ({
    select() { return this; },
    lean: async () => ({
      _id: userId,
      name: 'Test User',
      email: 'test@example.com',
      role,
      isActive: true,
      sessionVersion: 0,
    }),
  });
  Counter.create = async (data) => {
    createCalls += 1;
    return { _id: userId, ...data };
  };
  Counter.findById = () => ({
    lean: async () => ({
      _id: userId,
      name: 'Existing counter',
      code: 'OLD',
      services: ['Service A'],
      capacity: 1,
      avgServiceMinutes: 10,
      operatingHours: { start: '09:00', end: '17:00' },
      slotDurationMinutes: 30,
      breaks: [],
      daysOfWeek: [1, 2, 3, 4, 5],
    }),
  });
  Counter.findByIdAndUpdate = async () => {
    updateCalls += 1;
    return {
      _id: userId,
      name: 'Existing counter',
      code: 'OLD',
      services: ['Service A'],
      capacity: 1,
      avgServiceMinutes: 10,
      operatingHours: { start: '09:00', end: '17:00' },
      slotDurationMinutes: 30,
      breaks: [],
      daysOfWeek: [1, 2, 3, 4, 5],
      isActive: false,
    };
  };
  Appointment.exists = async () => false;
  setSocketServer({
    use() {},
    on() {},
    to(rooms) {
      return { emit: (event, payload) => emitted.push({ rooms, event, payload }) };
    },
    in() { return { disconnectSockets() {} }; },
  });

  const server = http.createServer(createApp());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/counters`;
  const token = createSessionToken({ _id: userId }, process.env.JWT_SECRET);
  const post = (body) => fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  try {
    const body = {
      name: 'Counter',
      code: 'C1',
      services: ['Service A'],
      operatingHours: { start: '09:00', end: '17:00' },
      slotDurationMinutes: 30,
      breaks: [{ start: '12:00', end: '12:30' }],
      daysOfWeek: [1, 2, 3, 4, 5],
    };

    const staffResponse = await post(body);
    assert.equal(staffResponse.status, 403);
    assert.equal(createCalls, 0);

    role = 'admin';
    const invalidSchedule = await post({
      ...body,
      operatingHours: { start: '17:00', end: '09:00' },
    });
    assert.equal(invalidSchedule.status, 400);
    assert.equal(createCalls, 0);

    const invalidServices = await post({ ...body, services: null });
    assert.equal(invalidServices.status, 400);
    assert.equal(createCalls, 0);

    const validResponse = await post(body);
    assert.equal(validResponse.status, 201);
    const created = await validResponse.json();
    assert.equal(created.slotDurationMinutes, 30);
    assert.deepEqual(created.daysOfWeek, [1, 2, 3, 4, 5]);
    assert.equal(createCalls, 1);
    assert.ok(emitted.some((item) => item.payload.type === 'counter.created'));

    const patchResponse = await fetch(`${url}/${userId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        breaks: [
          { start: '10:00', end: '11:00' },
          { start: '10:30', end: '11:30' },
        ],
      }),
    });
    assert.equal(patchResponse.status, 400);
    assert.equal(updateCalls, 0);

    const toggleResponse = await fetch(`${url}/${userId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ isActive: false }),
    });
    assert.equal(toggleResponse.status, 200);
    assert.equal(updateCalls, 1);
    assert.ok(emitted.some((item) => item.payload.type === 'counter.updated'));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    User.findById = previousFindById;
    Counter.findById = previousCounterFindById;
    Counter.findByIdAndUpdate = previousCounterFindByIdAndUpdate;
    Appointment.exists = previousAppointmentExists;
    Counter.create = previousCreate;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});

test('students can cancel only their own waiting token and publish its scoped update', async () => {
  const previousSecret = process.env.JWT_SECRET;
  const previousFindById = User.findById;
  const previousFindOne = Token.findOne;
  const previousFindOneAndUpdate = Token.findOneAndUpdate;
  const userId = '507f1f77bcf86cd799439011';
  const tokenId = '507f1f77bcf86cd799439012';
  const publicCode = '11111111-2222-4333-8444-555555555555';
  let tokenRecord = null;
  const emitted = [];
  process.env.JWT_SECRET = 'test-secret-with-more-than-thirty-two-characters';
  User.findById = () => ({
    select() { return this; },
    lean: async () => ({
      _id: userId,
      name: 'Student',
      email: 'student@example.com',
      role: 'student',
      isActive: true,
      sessionVersion: 0,
    }),
  });
  Token.findOne = async (filter) => (
    tokenRecord
      && tokenRecord._id === filter._id
      && tokenRecord.userId === filter.userId
      ? { ...tokenRecord }
      : null
  );
  Token.findOneAndUpdate = async (filter, update) => {
    if (!tokenRecord || tokenRecord.status !== filter.status
      || tokenRecord.userId !== filter.userId) return null;
    tokenRecord = { ...tokenRecord, ...update };
    return { ...tokenRecord };
  };
  setSocketServer({
    use() {},
    on() {},
    to(rooms) {
      return { emit: (event, payload) => emitted.push({ rooms, event, payload }) };
    },
    in() { return { disconnectSockets() {} }; },
  });

  const server = http.createServer(createApp());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/tokens/${tokenId}/cancel`;
  const bearer = createSessionToken({ _id: userId }, process.env.JWT_SECRET);
  const cancel = () => fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${bearer}` },
  });

  try {
    let response = await cancel();
    assert.equal(response.status, 404);

    tokenRecord = {
      _id: tokenId,
      userId: '507f1f77bcf86cd799439099',
      counterId: '507f1f77bcf86cd799439013',
      status: 'waiting',
      publicCode,
      appointmentId: null,
    };
    response = await cancel();
    assert.equal(response.status, 404);
    assert.equal(tokenRecord.status, 'waiting');

    tokenRecord.userId = userId;
    tokenRecord.status = 'serving';
    response = await cancel();
    assert.equal(response.status, 409);
    tokenRecord.status = 'waiting';
    response = await cancel();
    assert.equal(response.status, 200);
    assert.equal(tokenRecord.status, 'cancelled');
    assert.ok(emitted.some((item) => item.rooms.includes(`user:${userId}`)));
    assert.ok(emitted.some((item) => item.rooms === `ticket:${publicCode}`));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    User.findById = previousFindById;
    Token.findOne = previousFindOne;
    Token.findOneAndUpdate = previousFindOneAndUpdate;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});
