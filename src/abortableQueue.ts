type QueueWaiter = {
  resolve: () => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
};

/** A FIFO semaphore whose queued work can be removed by AbortSignal. */
export class AbortableQueue {
  private active = 0;
  private readonly waiters: QueueWaiter[] = [];

  private readonly concurrency: number;

  constructor(concurrency = 1) {
    this.concurrency = concurrency;
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
      throw new Error("Queue concurrency must be a positive integer.");
    }
  }

  private abortError(signal?: AbortSignal): Error {
    return signal?.reason instanceof Error
      ? signal.reason
      : new DOMException("Операцію скасовано", "AbortError");
  }

  private throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) throw this.abortError(signal);
  }

  private release(): void {
    while (this.waiters.length > 0) {
      const next = this.waiters.shift()!;
      if (next.signal?.aborted) {
        if (next.onAbort) next.signal.removeEventListener("abort", next.onAbort);
        next.reject(this.abortError(next.signal));
        continue;
      }
      if (next.onAbort) next.signal?.removeEventListener("abort", next.onAbort);
      next.resolve();
      return;
    }
    this.active = Math.max(0, this.active - 1);
  }

  async run<T>(
    operation: () => Promise<T>,
    signal?: AbortSignal,
    onQueued?: () => void,
  ): Promise<T> {
    this.throwIfAborted(signal);
    if (this.active < this.concurrency) {
      this.active += 1;
    } else {
      onQueued?.();
      await new Promise<void>((resolve, reject) => {
        const waiter: QueueWaiter = { resolve, reject, signal };
        if (signal) {
          waiter.onAbort = () => {
            const index = this.waiters.indexOf(waiter);
            if (index >= 0) this.waiters.splice(index, 1);
            reject(this.abortError(signal));
          };
          signal.addEventListener("abort", waiter.onAbort, { once: true });
        }
        this.waiters.push(waiter);
      });
    }

    try {
      this.throwIfAborted(signal);
      return await operation();
    } finally {
      this.release();
    }
  }

  get pendingCount(): number {
    return this.waiters.length;
  }

  get activeCount(): number {
    return this.active;
  }
}
