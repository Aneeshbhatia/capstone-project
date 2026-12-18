const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateWait, getPositionInQueue } = require('../src/services/queue-core');
const { dateKey, getDayBounds } = require('../src/services/time');
const { fallbackForecast } = require('../src/services/recommendations');
const { slotStartAt } = require('../src/services/appointment-capacity');
const Counter = require('../src/models/Counter');
const { generateSlots, isSlotAllowed, normalizeSchedule } = require('../src/services/counter-schedule');

test('estimates queue workload across counter capacity and remaining service time', () => {
  const now = new Date('2026-01-01T10:10:00Z');
  const result = calculateWait([
    { status: 'serving', startedAt: new Date('2026-01-01T10:05:00Z') },
    { status: 'waiting', startedAt: null },
    { status: 'waiting', startedAt: null },
  ], 10, 2, now);

  assert.deepEqual(result, { waitMinutes: 13, waitingCount: 2, servingCount: 1 });
});

test('mixed-service queues use each active token service duration', () => {
  const now = new Date('2026-01-01T10:10:00Z');
  const result = calculateWait([
    { service: 'short', status: 'serving', startedAt: new Date('2026-01-01T10:05:00Z') },
    { service: 'long', status: 'waiting', startedAt: null },
    { service: 'medium', status: 'serving', startedAt: new Date('2026-01-01T10:10:00Z') },
  ], new Map([['short', 10], ['long', 30], ['medium', 20]]), 2, now);

  assert.deepEqual(result, { waitMinutes: 28, waitingCount: 1, servingCount: 2 });
});

test('returns zero wait for an empty queue', () => {
  assert.deepEqual(calculateWait([], 8, 1), {
    waitMinutes: 0,
    waitingCount: 0,
    servingCount: 0,
  });

  test('queue position uses FIFO waiting tokens and ignores serving tokens', () => {
    const tokens = [
      { _id: 'later', createdAt: new Date('2026-01-01T10:02:00Z'), status: 'waiting' },
      { _id: 'serving', createdAt: new Date('2026-01-01T10:00:00Z'), status: 'serving' },
      { _id: 'earlier', createdAt: new Date('2026-01-01T10:01:00Z'), status: 'waiting' },
    ];

    assert.equal(getPositionInQueue(tokens, 'earlier'), 1);
    assert.equal(getPositionInQueue(tokens, 'later'), 2);
    assert.equal(getPositionInQueue(tokens, 'serving'), null);
  });

  test('day boundaries follow the configured IANA timezone across DST', () => {
    const timezone = 'America/New_York';
    const before = getDayBounds(new Date('2026-03-08T12:00:00Z'), timezone);
    const after = getDayBounds(new Date('2026-03-09T12:00:00Z'), timezone);

    assert.equal(before.start.toISOString(), '2026-03-08T05:00:00.000Z');
    assert.equal(before.end.toISOString(), '2026-03-09T04:00:00.000Z');
    assert.equal(after.start.toISOString(), before.end.toISOString());
    assert.equal(dateKey(new Date('2026-03-09T03:59:59Z'), timezone), '2026-03-08');
  });

  test('fallback forecast estimates per-hour demand from weighted historical data', () => {
    const history = [
      { date: '2026-01-01', hour: 9, count: 10 },
      { date: '2026-01-08', hour: 9, count: 0 },
      { date: '2026-01-02', hour: 10, count: 4 },
    ];
    const forecast = fallbackForecast(history, '2026-01-15');

    assert.ok(forecast.get(9) > 0);
    assert.equal(forecast.get(10), 4);
    assert.equal(forecast.get(11), 0);
  });

  test('appointment capacity buckets default to 30-minute slots', () => {
    assert.equal(
      slotStartAt(new Date('2026-01-01T10:42:15Z')).toISOString(),
      '2026-01-01T10:30:00.000Z',
    );
  });

  test('appointment capacity uses local operating-hour alignment for fractional offsets', () => {
    const slot = new Date('2026-01-05T03:30:00Z');
    assert.equal(
      slotStartAt(slot, 60, { start: '09:00', end: '17:00' }, 'Asia/Kolkata').toISOString(),
      slot.toISOString(),
    );
  });

  test('counter operating hours exclude breaks and inactive weekdays', () => {
    const counter = {
      operatingHours: { start: '09:00', end: '12:00' },
      slotDurationMinutes: 30,
      breaks: [{ start: '10:00', end: '10:30' }],
      daysOfWeek: [1],
    };
    const slots = generateSlots(
      counter,
      new Date('2026-01-05T00:00:00Z'),
      new Date('2026-01-06T00:00:00Z'),
      'UTC',
    );

    assert.deepEqual(slots.map((slot) => slot.toISOString()), [
      '2026-01-05T09:00:00.000Z',
      '2026-01-05T09:30:00.000Z',
      '2026-01-05T10:30:00.000Z',
      '2026-01-05T11:00:00.000Z',
      '2026-01-05T11:30:00.000Z',
    ]);
    assert.equal(isSlotAllowed(counter, new Date('2026-01-05T10:00:00Z'), 'UTC'), false);
    assert.equal(isSlotAllowed(counter, new Date('2026-01-06T09:00:00Z'), 'UTC'), false);
    assert.throws(() => normalizeSchedule({ slotDurationMinutes: 20 }), /15-minute increment/);
    assert.throws(() => normalizeSchedule({ operatingHours: null }), /operatingHours must contain/);
  });

  test('counter services normalize nullable and duplicate strings but reject invalid types', () => {
    const empty = new Counter({ name: 'Counter', code: 'N1', services: null });
    assert.deepEqual(empty.services, []);
    const unique = new Counter({ name: 'Counter', code: 'N2', services: [' Docs ', '', 'Docs'] });
    assert.deepEqual(unique.services, ['Docs']);
    const invalid = new Counter({ name: 'Counter', code: 'N3' });
    invalid.services = 'Docs';
    assert.ok(invalid.validateSync().errors.services);
    const invalidEntry = new Counter({ name: 'Counter', code: 'N4' });
    invalidEntry.services = ['Docs', 4];
    assert.ok(invalidEntry.validateSync().errors.services);
  });
});
