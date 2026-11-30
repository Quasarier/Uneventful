export const REALTIME_SOCKET_EVENTS = {
  join: 'dashboard:join',
  leave: 'dashboard:leave',
  update: 'dashboard:update',
  accessRevoked: 'dashboard:access-revoked',
} as const;

export const REALTIME_CLIENT_EVENTS = [
  REALTIME_SOCKET_EVENTS.join,
  REALTIME_SOCKET_EVENTS.leave,
] as const;
