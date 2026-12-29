import type { ClientToServerEvents, ServerToClientEvents } from '@kairo/shared';
import { io, type Socket } from 'socket.io-client';
import { requestSocketTicket } from './authApi';

export type KairoClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export function getSocketOrigin(): string {
  const configured = process.env.NEXT_PUBLIC_SOCKET_ORIGIN?.trim();
  if (configured && configured.length > 0) {
    return configured.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined') {
    return window.location.origin;
  }
  return 'http://localhost:4000';
}

export function createKairoSocket(): KairoClientSocket {
  const socket: KairoClientSocket = io(getSocketOrigin(), {
    autoConnect: false,
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: 8,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 8000,
    withCredentials: false,
    auth: (callback) => {
      void requestSocketTicket()
        .then((res) => {
          callback({ ticket: res.ticket });
        })
        .catch(() => {
          callback({ ticket: '' });
        });
    },
  });
  return socket;
}
