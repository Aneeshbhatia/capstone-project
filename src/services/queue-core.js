const Token = require('../models/Token');

async function averageServiceMinutes(counter, service, at = new Date()) {
  const since = new Date(at.getTime() - 30 * 86400000);
  const [history] = await Token.aggregate([
    {
      $match: {
        counterId: counter._id,
        service,
        status: 'completed',
        startedAt: { $gte: since, $ne: null },
        completedAt: { $ne: null },
      },
    },
    { $project: { duration: { $subtract: ['$completedAt', '$startedAt'] } } },
    { $group: { _id: null, averageMs: { $avg: '$duration' } } },
  ]);
  return history && history.averageMs > 0
    ? Math.max(1, history.averageMs / 60000)
    : counter.avgServiceMinutes;
}

function calculateWait(activeTokens, averages, capacity, at = new Date()) {
  const serviceAverage = (token) => {
    if (typeof averages === 'function') return averages(token.service);
    if (averages instanceof Map) return averages.get(token.service) || averages.get('default') || 0;
    return averages;
  };
  const work = activeTokens.reduce((total, token) => {
    const average = serviceAverage(token);
    if (token.status === 'serving') {
      const elapsed = token.startedAt ? (at - token.startedAt) / 60000 : 0;
      return total + Math.max(0, average - elapsed);
    }
    return token.status === 'waiting' ? total + average : total;
  }, 0);
  const waitingCount = activeTokens.filter((token) => token.status === 'waiting').length;
  const servingCount = activeTokens.filter((token) => token.status === 'serving').length;
  return {
    waitMinutes: Math.ceil(work / Math.max(1, capacity)),
    waitingCount,
    servingCount,
  };
}

async function estimateWait(counter, service, at = new Date()) {
  const targetAverage = await averageServiceMinutes(counter, service, at);
  const active = await Token.find({
    counterId: counter._id,
    status: { $in: ['waiting', 'serving'] },
  }).select('service status startedAt').lean();
  const services = [...new Set(active.map((token) => token.service))];
  const serviceAverages = new Map(await Promise.all(services.map(async (activeService) => [
    activeService,
    await averageServiceMinutes(counter, activeService, at),
  ])));
  serviceAverages.set('default', targetAverage);
  return {
    ...calculateWait(active, serviceAverages, counter.capacity, at),
    averageServiceMinutes: targetAverage,
  };
}

function getPositionInQueue(tokens, tokenId) {
  const waiting = tokens
    .filter((token) => token.status === 'waiting')
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)
      || String(a._id).localeCompare(String(b._id)));
  const position = waiting.findIndex((token) => String(token._id) === String(tokenId));
  return position < 0 ? null : position + 1;
}

module.exports = {
  averageServiceMinutes,
  calculateWait,
  estimateWait,
  getPositionInQueue,
};
