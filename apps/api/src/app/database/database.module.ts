import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';

export const PG_POOL = Symbol('PG_POOL');

export function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set (see .env.example; `make up` exports it)');
  }
  return url;
}

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      // Lazy: pg connects on first query, so the app (and /health) boots without a DB.
      useFactory: () => new Pool({ connectionString: databaseUrl(), max: 10 }),
    },
  ],
  exports: [PG_POOL],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
