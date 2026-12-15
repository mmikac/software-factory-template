/**
 * Integration test: real Nest app + real Postgres from this worktree's compose
 * project. Needs `make up` (the `notes` table comes from the Hasura migrations).
 * Run with `make test-int`.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../app.module';
import { configureApp } from '../configure-app';
import { databaseUrl } from '../database/database.module';

describe('Notes API (integration)', () => {
  let app: INestApplication;
  let pool: Pool;
  const tag = `int-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl() });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
  });

  afterAll(async () => {
    // Only remove rows this run created, so parallel runs and dev data are untouched.
    await pool.query('DELETE FROM notes WHERE title LIKE $1', [`${tag}%`]);
    await pool.end();
    await app.close();
  });

  it('GET /api/health answers ok', async () => {
    const res = await request(app.getHttpServer()).get('/api/health').expect(200);
    expect(res.body.status).toBe('ok');
  });

  it('creates, reads, lists and deletes a note', async () => {
    const created = await request(app.getHttpServer())
      .post('/api/notes')
      .send({ title: `${tag} first`, body: 'hello' })
      .expect(201);
    expect(created.body).toMatchObject({ title: `${tag} first`, body: 'hello' });
    const id = created.body.id as string;

    const fetched = await request(app.getHttpServer()).get(`/api/notes/${id}`).expect(200);
    expect(fetched.body.id).toBe(id);

    const listed = await request(app.getHttpServer()).get('/api/notes?limit=100').expect(200);
    expect(listed.body.map((n: { id: string }) => n.id)).toContain(id);

    await request(app.getHttpServer()).delete(`/api/notes/${id}`).expect(204);
    await request(app.getHttpServer()).get(`/api/notes/${id}`).expect(404);
  });

  it('rejects an invalid payload with 400', async () => {
    await request(app.getHttpServer()).post('/api/notes').send({ title: '' }).expect(400);
    await request(app.getHttpServer())
      .post('/api/notes')
      .send({ title: `${tag} x`, unexpected: true })
      .expect(400);
  });

  it('rejects a non-uuid id with 400', async () => {
    await request(app.getHttpServer()).get('/api/notes/not-a-uuid').expect(400);
  });
});
