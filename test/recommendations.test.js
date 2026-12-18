const test = require('node:test');
const assert = require('node:assert/strict');
const Token = require('../src/models/Token');
const {
  forecastHourlyDemand,
  historicalHourlyObservations,
  LOOKAHEAD_MINUTES,
} = require('../src/services/recommendations');

test('slot recommendations retain the eight-hour lookahead', () => {
  assert.equal(LOOKAHEAD_MINUTES, 480);
});

test('forecast identifies fallback source and local target-day boundaries', async () => {
  const previousAggregate = Token.aggregate;
  const previousFetch = global.fetch;
  const observedPipelines = [];
  Token.aggregate = (pipeline) => {
    observedPipelines.push(pipeline);
    return Promise.resolve([]);
  };
  global.fetch = async () => { throw new Error('forecast unavailable'); };

  try {
    const history = await historicalHourlyObservations(
      'Fallback test service',
      '2026-01-15',
      'Pacific/Kiritimati',
    );
    assert.equal(history.length, 30 * 24);
    assert.equal(
      observedPipelines[0][0].$match.createdAt.$lt.toISOString(),
      '2026-01-14T10:00:00.000Z',
    );

    const result = await forecastHourlyDemand(
      'Fallback test service unique',
      '2026-01-15',
      'Pacific/Kiritimati',
    );
    assert.equal(result.source, 'fallback');
    assert.equal(result.forecast.size, 24);
    assert.ok([...result.forecast.values()].every((value) => value === 0));
  } finally {
    Token.aggregate = previousAggregate;
    global.fetch = previousFetch;
  }
});

test('forecast keeps Python source distinguishable from fallback', async () => {
  const previousAggregate = Token.aggregate;
  const previousFetch = global.fetch;
  Token.aggregate = () => Promise.resolve([]);
  global.fetch = async () => ({
    ok: true,
    json: async () => ({
      forecast: Array.from({ length: 24 }, (_, hour) => ({ hour, expectedTokens: hour })),
    }),
  });

  try {
    const result = await forecastHourlyDemand('Python test service', '2026-01-16', 'UTC');
    assert.equal(result.source, 'python');
    assert.equal(result.forecast.get(12), 12);
  } finally {
    Token.aggregate = previousAggregate;
    global.fetch = previousFetch;
  }
});
