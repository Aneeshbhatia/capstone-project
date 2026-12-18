import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { SOCKET_URL } from '../lib/api.js';

export default function usePublicTicketSocket(publicCode, onUpdate) {
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!publicCode) return undefined;
    const socket = io(SOCKET_URL, {
      auth: {},
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 10000,
      timeout: 10000,
    });
    const subscribe = () => {
      socket.emit('ticket:subscribe', publicCode, (result) => {
        setConnected(Boolean(result && result.subscribed));
      });
    };
    const handleUpdate = (payload) => {
      if (payload?.publicCode === publicCode) onUpdate(payload);
    };

    socket.on('connect', subscribe);
    socket.on('disconnect', () => setConnected(false));
    socket.on('connect_error', () => setConnected(false));
    socket.on('queue:updated', handleUpdate);

    return () => {
      if (socket.connected) socket.emit('ticket:unsubscribe', publicCode);
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [publicCode, onUpdate]);

  return connected;
}
