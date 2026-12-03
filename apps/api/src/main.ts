import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import type { Environment } from './config/environment';
import { assertE2eAuthBypassNotEnabledInProduction } from './config/e2e-auth-bypass.guard';
import { HttpExceptionFilter } from './http-exception.filter';
import { createCorsOptions, disableExpressPoweredBy, helmetOptions } from './http-security';
import { configureRequestBodyLimits } from './request-body-limits';
import { RealtimeIoAdapter } from './realtime/realtime-io.adapter';
import { DeniedAccessProbeTracker } from './observability/denied-access-probe-tracker';
import { ErrorTrackingService } from './observability/error-tracking.service';
import { MetricsService } from './observability/metrics.service';
import { createRequestLoggingMiddleware } from './observability/request-logging.middleware';

async function bootstrap(): Promise<void> {
  const { AppModule } = await import('./app.module');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    bodyParser: false,
  });
  app.enableShutdownHooks();
  const config = app.get(ConfigService<Environment, true>);
  app.use(
    createRequestLoggingMiddleware(app.get(MetricsService), app.get(DeniedAccessProbeTracker)),
  );
  app.useWebSocketAdapter(new RealtimeIoAdapter(app, config.get('WEB_ORIGIN', { infer: true })));

  app
    .getHttpAdapter()
    .getInstance()
    .set('trust proxy', config.get('TRUST_PROXY_HOPS', { infer: true }));
  configureRequestBodyLimits(app);
  app.setGlobalPrefix('api/v1');
  disableExpressPoweredBy(app.getHttpAdapter().getInstance());
  app.use(helmet(helmetOptions));
  app.enableCors(createCorsOptions(config.get('WEB_ORIGIN', { infer: true })));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter(app.get(ErrorTrackingService)));

  await app.listen(config.get('PORT', { infer: true }), '0.0.0.0');
}

assertE2eAuthBypassNotEnabledInProduction(process.env);
void bootstrap();
