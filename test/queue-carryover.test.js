const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const Token = require('../src/models/Token');
const User = require('../src/models/User');
const createApp = require('../src/app');
const { createSessionToken } = require('../src/services/auth');

test('board and display include previous-day active tokens in waits and positions', async () => {
  const previousSecret = process.env.JWT_SECRET;
  const secret = 'queue-carryover-test-secret-with-at-least-thirty-two-characters';
  process.env.JWT_SECRET = secret;
  const userId = '507f1f77bcf86cd799439021';
  const counterId = '507f1f77bcf86cd799439022';
  const counter = {
    _id: counterId,
    name: 'Counter Q',
    code: 'Q',
    capacity: 1,
    avgServiceMinutes: 15,
  };
  const previousDayToken = {
    _id: '507f1f77bcf86cd799439023',
    counterId: counter,
    tokenNumber: 8,
    service: 'Documents',
    status: 'waiting',
    createdAt: new Date(Date.now() - 86400000),
    startedAt: null,
  };
  const previousFindById = User.findById;
  const previousTokenFind = Token.find;
  const previousTokenAggregate = Token.aggregate;
  const filters = [];
  User.findById = () => ({
    select() { return this; },
    lean: async () => ({
      _id: userId,
      name: 'Staff',
      email: 'staff@example.com',
      role: 'staff',
      isActive: true,
      sessionVersion: 0,
    }),
  });
  Token.aggregate = async () => [];
  Token.find = (filter) => {
    filters.push(filter);
    return {
      select() { return this; },
      populate() { return this; },
      sort() { return this; },
      lean: async () => [previousDayToken],
    };
  };
  const token = createSessionToken({ _id: userId }, secret);

  const server = http.createServer(createApp());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const boardResponse = await fetch(`${baseUrl}/api/board`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(boardResponse.status, 200);
    const board = await boardResponse.json();
    assert.equal(board[0].waiting.length, 1);
    assert.equal(board[0].waiting[0].queuePosition, 1);
    assert.equal(board[0].waiting[0].waitMinutes, 15);
    assert.ok(new Date(board[0].waiting[0].createdAt) < new Date(Date.now() - 3600000));
    assert.ok(filters.every((filter) => filter.createdAt === undefined));

    filters.length = 0;
    const displayResponse = await fetch(`${baseUrl}/api/display`);
    assert.equal(displayResponse.status, 200);
    const display = await displayResponse.json();
    assert.equal(display.counters[0].waiting.length, 1);
    assert.equal(display.counters[0].waiting[0].queuePosition, 1);
    assert.ok(filters.every((filter) => filter.createdAt === undefined));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    User.findById = previousFindById;
    Token.find = previousTokenFind;
    Token.aggregate = previousTokenAggregate;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});
