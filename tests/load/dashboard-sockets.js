import ws from 'k6/ws';
import { check } from 'k6';
import { Rate, Trend } from 'k6/metrics';
import { sleep } from 'k6';
import { apiOrigin, createFixture, createSession, deleteFixture } from './common.js';

const socketFailures = new Rate('dashboard_socket_failures');
const socketJoinDuration = new Trend('dashboard_socket_join', true);

export const options = {
  scenarios: {
    dashboard_sockets: {
      executor: 'per-vu-iterations',
      vus: 50,
      iterations: 1,
      maxDuration: '3m',
    },
  },
  thresholds: {
    dashboard_socket_failures: ['rate<0.02'],
    dashboard_socket_join: ['p(95)<3000'],
  },
};

export function setup() {
  const fixture = createFixture({
    organizerCount: 50,
    studentCount: 2,
    eventCapacity: 2,
  });
  const organizers = Array.from({ length: 50 }, (_, index) =>
    createSession(fixture.fixtureId, 'organizer', index),
  );
  return { ...fixture, organizers };
}

export default function (data) {
  const organizer = data.organizers[__VU - 1];
  const socketUrl = `${apiOrigin.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`;
  const startedAt = Date.now();
  let joined = false;
  let namespaceConnected = false;

  const response = ws.connect(
    socketUrl,
    { headers: { Origin: __ENV.WEB_ORIGIN ?? 'http://localhost:3000' } },
    (socket) => {
      socket.on('message', (message) => {
        if (typeof message !== 'string') return;
        if (message.startsWith('0{')) {
          socket.send(`40/realtime,${JSON.stringify({ accessToken: organizer.accessToken })}`);
        } else if (message.startsWith('40/realtime,')) {
          namespaceConnected = true;
          socket.send(
            `42/realtime,1${JSON.stringify(['dashboard:join', { eventId: data.eventId }])}`,
          );
        } else if (message.startsWith('43/realtime,')) {
          try {
            const payload = JSON.parse(message.slice('43/realtime,1'.length));
            joined = payload[0]?.ok === true;
          } catch {
            joined = false;
          }
          socket.close();
        } else if (message === '2') {
          socket.send('3');
        }
      });
      socket.setTimeout(() => socket.close(), 10_000);
      socket.on('close', () => {
        socketJoinDuration.add(Date.now() - startedAt);
      });
    },
  );

  const success = response && response.status === 101 && namespaceConnected && joined;
  check(response, { 'dashboard socket joins': () => success });
  socketFailures.add(!success);
  sleep(0.1);
}

export function teardown(data) {
  deleteFixture(data.fixtureId);
}
