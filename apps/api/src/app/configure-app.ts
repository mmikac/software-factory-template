import { INestApplication, ValidationPipe } from '@nestjs/common';

/**
 * Global app setup shared by main.ts and the integration tests, so tests run
 * against exactly the same pipes and prefix as the real server.
 */
export function configureApp(app: INestApplication): INestApplication {
  app.setGlobalPrefix('api');
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  app.enableShutdownHooks();
  return app;
}
