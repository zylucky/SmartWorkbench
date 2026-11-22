import { Injectable } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import { filter, map } from 'rxjs/operators';
import type { SseEvent } from '@shuzi/contracts';

/**
 * SSE 事件总线。
 *
 * 内存实现：单进程内广播。后续要多实例横向扩展时，
 * 把 publish 换成 Redis Pub/Sub 即可，订阅端接口不变。
 */
@Injectable()
export class EventsService {
  private readonly subject = new Subject<SseEvent>();

  /** 向所有订阅者广播 */
  publish(event: SseEvent): void {
    this.subject.next(event);
  }

  /** 订阅某个 runId 的事件；runId 为空则订阅全部 */
  subscribe(runId?: string): Observable<SseEvent> {
    return this.subject.asObservable().pipe(
      filter((e) => !runId || 'runId' in e === false || e.runId === runId),
      map((e) => e),
    );
  }

  /** 供 SSE Controller 转成原生 Observable */
  stream(runId?: string): Observable<{ data: string }> {
    return new Observable((subscriber) => {
      const sub = this.subscribe(runId).subscribe({
        next: (e) => subscriber.next({ data: JSON.stringify(e) }),
        error: (err) => subscriber.error(err),
        complete: () => subscriber.complete(),
      });
      return () => sub.unsubscribe();
    });
  }
}
