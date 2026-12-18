const test = require('node:test');
const assert = require('node:assert/strict');
const { requireAdmin, requireStaff } = require('../src/middleware/auth');
const {
  createSessionToken,
  hashPassword,
  verifyPassword,
  verifySessionToken,
} = require('../src/services/auth');

test('password hashes verify without storing the original password', async () => {
  const password = 'correct-horse-battery';
  const passwordHash = await hashPassword(password);

  assert.notEqual(passwordHash, password);
  assert.equal(await verifyPassword(password, passwordHash), true);
  assert.equal(await verifyPassword('incorrect-password', passwordHash), false);
});

test('sessions reject tampering and expired tokens', () => {
  const secret = 'a-secret-with-at-least-thirty-two-characters';
  const token = createSessionToken({ _id: 'student-123' }, secret, 1_800_000_000_000);

  assert.deepEqual(verifySessionToken(token, secret, 1_800_000_001_000), {
    userId: 'student-123',
    sessionVersion: 0,
  });
  assert.equal(verifySessionToken(token, `${secret}changed`, 1_800_000_001_000), null);
  assert.equal(verifySessionToken(token, secret, 1_800_050_000_000), null);
});

test('session signing requires a sufficiently long secret', () => {
  assert.throws(
    () => createSessionToken({ _id: 'student-123' }, 'short'),
    /at least 32 characters/,
  );
});

test('administrator middleware rejects student accounts', () => {
  let statusCode;
  let responseBody;
  let nextCalled = false;
  const response = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(body) {
      responseBody = body;
      return this;
    },
  };

  requireAdmin({ user: { role: 'student' } }, response, () => { nextCalled = true; });

  assert.equal(statusCode, 403);
  assert.deepEqual(responseBody, { error: 'Administrator access required' });
  assert.equal(nextCalled, false);
});

test('staff middleware permits staff while administrator middleware remains admin-only', () => {
  let statusCode;
  let nextCalled = false;
  const response = {
    status(code) {
      statusCode = code;
      return this;
    },
    json() {},
  };
  const request = { user: { role: 'staff' } };

  requireStaff(request, response, () => { nextCalled = true; });
  assert.equal(nextCalled, true);

  nextCalled = false;
  requireAdmin(request, response, () => { nextCalled = true; });
  assert.equal(statusCode, 403);
  assert.equal(nextCalled, false);
});
