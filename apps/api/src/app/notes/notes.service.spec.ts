import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Note } from './note';
import { MAX_LIST_LIMIT, NotesService } from './notes.service';
import { NotesRepository } from './notes.repository';

const note = (overrides: Partial<Note> = {}): Note => ({
  id: '00000000-0000-4000-8000-000000000001',
  title: 'First',
  body: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  ...overrides,
});

describe('NotesService', () => {
  let service: NotesService;
  let repo: jest.Mocked<Pick<NotesRepository, 'create' | 'findById' | 'list' | 'delete'>>;

  beforeEach(async () => {
    repo = {
      create: jest.fn(),
      findById: jest.fn(),
      list: jest.fn(),
      delete: jest.fn(),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [NotesService, { provide: NotesRepository, useValue: repo }],
    }).compile();
    service = moduleRef.get(NotesService);
  });

  it('trims the title and defaults body to null on create', async () => {
    repo.create.mockResolvedValue(note());
    await service.create({ title: '  First  ' });
    expect(repo.create).toHaveBeenCalledWith('First', null);
  });

  it('returns a note by id', async () => {
    repo.findById.mockResolvedValue(note());
    await expect(service.get(note().id)).resolves.toEqual(note());
  });

  it('throws NotFoundException for a missing note', async () => {
    repo.findById.mockResolvedValue(null);
    await expect(service.get(note().id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each([
    [0, 1],
    [-5, 1],
    [10, 10],
    [MAX_LIST_LIMIT + 50, MAX_LIST_LIMIT],
  ])('clamps list limit %p to %p', async (input, expected) => {
    repo.list.mockResolvedValue([]);
    await service.list(input);
    expect(repo.list).toHaveBeenCalledWith(expected);
  });

  it('throws NotFoundException when deleting a missing note', async () => {
    repo.delete.mockResolvedValue(false);
    await expect(service.remove(note().id)).rejects.toBeInstanceOf(NotFoundException);
  });
});
