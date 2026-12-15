import { Injectable, NotFoundException } from '@nestjs/common';
import { CreateNoteDto } from './dto/create-note.dto';
import { Note } from './note';
import { NotesRepository } from './notes.repository';

export const MAX_LIST_LIMIT = 100;

@Injectable()
export class NotesService {
  constructor(private readonly repo: NotesRepository) {}

  create(dto: CreateNoteDto): Promise<Note> {
    return this.repo.create(dto.title.trim(), dto.body ?? null);
  }

  async get(id: string): Promise<Note> {
    const note = await this.repo.findById(id);
    if (!note) {
      throw new NotFoundException(`Note ${id} not found`);
    }
    return note;
  }

  list(limit = 20): Promise<Note[]> {
    const safeLimit = Math.min(Math.max(1, Math.trunc(limit) || 1), MAX_LIST_LIMIT);
    return this.repo.list(safeLimit);
  }

  async remove(id: string): Promise<void> {
    if (!(await this.repo.delete(id))) {
      throw new NotFoundException(`Note ${id} not found`);
    }
  }
}
