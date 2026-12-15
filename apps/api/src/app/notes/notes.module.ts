import { Module } from '@nestjs/common';
import { NotesController } from './notes.controller';
import { NotesRepository } from './notes.repository';
import { NotesService } from './notes.service';

/**
 * Example feature module. It shows the layout every feature follows
 * (controller -> service -> repository, DTOs with class-validator, unit specs
 * next to the code, an integration spec against real Postgres). Replace or
 * delete it when the project gets its first real feature.
 */
@Module({
  controllers: [NotesController],
  providers: [NotesService, NotesRepository],
  exports: [NotesService],
})
export class NotesModule {}
