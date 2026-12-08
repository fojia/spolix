import type { RealtimeEvent } from '@app/shared';
import { EventEmitter } from 'node:events';

export type AccessScope = { userId: string } | { sessionId: string } | { projectId: string };

/** In-process event bus: a single instance is enough for the target deployment size. */
export class EventBus {
  private readonly emitter = new EventEmitter().setMaxListeners(0);

  publish(event: RealtimeEvent) {
    this.emitter.emit('event', event);
  }

  subscribe(listener: (event: RealtimeEvent) => void) {
    this.emitter.on('event', listener);
    return () => void this.emitter.off('event', listener);
  }

  revoke(scope: AccessScope) {
    this.emitter.emit('revoke', scope);
  }

  onRevoke(listener: (scope: AccessScope) => void) {
    this.emitter.on('revoke', listener);
    return () => void this.emitter.off('revoke', listener);
  }
}
