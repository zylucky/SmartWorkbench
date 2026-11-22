import { Controller, Param, Sse } from '@nestjs/common';
import type { Observable } from 'rxjs';
import { EventsService } from './events.service';

/**
 * SSE 事件流。
 * 前端管线执行时连这个接口，逐步接收步骤进度。
 */
@Controller('api/v1/events')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Sse('runs/:runId')
  runEvents(@Param('runId') runId: string): Observable<{ data: string }> {
    return this.events.stream(runId);
  }

  @Sse('global')
  globalEvents(): Observable<{ data: string }> {
    return this.events.stream();
  }
}
