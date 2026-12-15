import { Test } from '@nestjs/testing';
import { NotesController } from './notes.controller';
import { NotesService } from './notes.service';

describe('NotesController', () => {
  let controller: NotesController;
  let service: jest.Mocked<Pick<NotesService, 'create' | 'get' | 'list' | 'remove'>>;

  beforeEach(async () => {
    service = { create: jest.fn(), get: jest.fn(), list: jest.fn(), remove: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      controllers: [NotesController],
      providers: [{ provide: NotesService, useValue: service }],
    }).compile();
    controller = moduleRef.get(NotesController);
  });

  it('delegates create to the service', async () => {
    await controller.create({ title: 'Hello' });
    expect(service.create).toHaveBeenCalledWith({ title: 'Hello' });
  });

  it('delegates list with the given limit', async () => {
    service.list.mockResolvedValue([]);
    await expect(controller.list(5)).resolves.toEqual([]);
    expect(service.list).toHaveBeenCalledWith(5);
  });
});
