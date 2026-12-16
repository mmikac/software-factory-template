import {
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { CreateNoteDto } from './dto/create-note.dto';
import { Note } from './note';
import { NotesService } from './notes.service';

@Controller('notes')
export class NotesController {
  constructor(private readonly notes: NotesService) {}

  @Post()
  create(@Body() dto: CreateNoteDto): Promise<Note> {
    return this.notes.create(dto);
  }

  @Get()
  list(@Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number): Promise<Note[]> {
    return this.notes.list(limit);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<Note> {
    return this.notes.get(id);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.notes.remove(id);
  }
}
