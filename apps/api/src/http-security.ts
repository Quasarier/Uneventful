import type { Express } from 'express';

export function createCorsOptions(webOrigin: string) {
  return {
    origin: [webOrigin],
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Uneventful-CSRF'],
    exposedHeaders: ['Content-Disposition'],
    maxAge: 600,
  };
}

export function disableExpressPoweredBy(app: Pick<Express, 'disable'>): void {
  app.disable('x-powered-by');
}

export const helmetOptions = {
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' as const },
};
