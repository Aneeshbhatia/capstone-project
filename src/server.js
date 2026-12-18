require('dotenv').config();
const http = require('http');
const mongoose = require('mongoose');
const { Server } = require('socket.io');
const createApp = require('./app');
const { ensureAdminAccount } = require('./services/admin-bootstrap');
const { setSocketServer } = require('./services/live-board');
const { getTimeZone } = require('./services/time');

async function start() {
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI is required');
  }
  if (!process.env.JWT_SECRET || Buffer.byteLength(process.env.JWT_SECRET) < 32) {
    throw new Error('JWT_SECRET must be configured with at least 32 characters');
  }
  getTimeZone();

  await mongoose.connect(process.env.MONGODB_URI);
  await ensureAdminAccount();
  const app = createApp();
  const server = http.createServer(app);
  const allowedOrigins = (process.env.CLIENT_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim());
  const io = new Server(server, {
    cors: { origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins },
  });
  setSocketServer(io);

  const port = Number(process.env.PORT) || 5000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, resolve);
  });
  console.log(`Queue API listening on port ${port}`);
  return { io, server };
}

async function shutdown({ io, server }) {
  if (io) await new Promise((resolve) => io.close(resolve));
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
}

if (require.main === module) {
  let running;
  start()
    .then((servers) => {
      running = servers;
      const stop = () => {
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
        shutdown(running).catch((error) => {
          console.error('Unable to shut down queue API cleanly:', error);
          process.exitCode = 1;
        });
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    })
    .catch(async (error) => {
      console.error('Unable to start queue API:', error);
      await mongoose.disconnect().catch(() => {});
      process.exitCode = 1;
    });
}

module.exports = { shutdown, start };
