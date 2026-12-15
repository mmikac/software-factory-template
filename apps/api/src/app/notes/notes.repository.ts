import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { Note } from './note';

interface NoteRow {
  id: string;
  title: string;
  body: string | null;
  created_at: Date;
}

const toNote = (row: NoteRow): Note => ({
  id: row.id,
  title: row.title,
  body: row.body,
  createdAt: row.created_at,
});

/**
 * Data access for `public.notes`. The table is owned by the Hasura migrations in
 * `hasura/migrations/default`; this class never creates or alters schema.
 */
@Injectable()
export class NotesRepository {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async create(title: string, body: string | null): Promise<Note> {
    const { rows } = await this.pool.query<NoteRow>(
      'INSERT INTO notes (title, body) VALUES ($1, $2) RETURNING id, title, body, created_at',
      [title, body],
    );
    return toNote(rows[0]);
  }

  async findById(id: string): Promise<Note | null> {
    const { rows } = await this.pool.query<NoteRow>(
      'SELECT id, title, body, created_at FROM notes WHERE id = $1',
      [id],
    );
    return rows[0] ? toNote(rows[0]) : null;
  }

  async list(limit: number): Promise<Note[]> {
    const { rows } = await this.pool.query<NoteRow>(
      'SELECT id, title, body, created_at FROM notes ORDER BY created_at DESC, id LIMIT $1',
      [limit],
    );
    return rows.map(toNote);
  }

  async delete(id: string): Promise<boolean> {
    const { rowCount } = await this.pool.query('DELETE FROM notes WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }
}
