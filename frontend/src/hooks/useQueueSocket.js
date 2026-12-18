import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { SOCKET_URL } from '../lib/api.js';

export default function useQueueSocket(onQueueUpdated, enabled = true) {
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const token = localStorage.getItem('queuewise-session');
    if (!enabled || !token) {
      setConnected(false);
      return undefined;
    }
    const socket = io(SOCKET_URL, {
      auth: { token },
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 10000,
      timeout: 10000,
    });
    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    socket.on('connect_error', (error) => {
      setConnected(false);
      if (error.message === 'Authentication required') {
        socket.disconnect();
        localStorage.removeItem('queuewise-session');
        window.dispatchEvent(new CustomEvent('queuewise:unauthorized'));
      }
    });
    socket.on('queue:updated', onQueueUpdated);
    return () => {
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [enabled, onQueueUpdated]);

  return connected;
}
