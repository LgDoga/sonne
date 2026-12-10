export type SharedOperationSubscriber = {
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
};

export type SharedOperationEntry<T> = {
  controller: AbortController;
  promise: Promise<T>;
  subscribers: Set<SharedOperationSubscriber>;
  progressSubscribers: Map<SharedOperationSubscriber, () => void>;
  settled: boolean;
};

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Операцію скасовано", "AbortError");
}

export function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortReason(signal));

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(abortReason(signal));
    };
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { cleanup(); resolve(value); },
      (error: unknown) => { cleanup(); reject(error); },
    );
  });
}

/** Returns only a live shared operation; an aborted entry must never poison a later subscriber. */
export function getReusableSharedOperation<T>(
  registry: Map<string, SharedOperationEntry<T>>,
  key: string,
): SharedOperationEntry<T> | undefined {
  const entry = registry.get(key);
  if (!entry) return undefined;
  if (!entry.controller.signal.aborted) return entry;
  if (registry.get(key) === entry) registry.delete(key);
  return undefined;
}

/** Releases progress callbacks after the shared operation's background phase is complete. */
export function releaseSharedOperationProgress<T>(entry: SharedOperationEntry<T>): void {
  for (const release of [...entry.progressSubscribers.values()]) release();
}

/** Detaches one consumer independently and aborts shared work only after the final consumer leaves. */
export function subscribeToSharedOperation<T>(
  entry: SharedOperationEntry<T>,
  subscriber: SharedOperationSubscriber,
): Promise<T> {
  if (entry.controller.signal.aborted) {
    return Promise.reject(entry.controller.signal.reason ?? new DOMException("Операцію скасовано", "AbortError"));
  }
  if (subscriber.signal?.aborted) return Promise.reject(abortReason(subscriber.signal));

  entry.subscribers.add(subscriber);
  let detached = false;
  let progressReleased = false;
  const releaseProgress = () => {
    if (progressReleased) return;
    progressReleased = true;
    subscriber.signal?.removeEventListener("abort", onAbort);
    entry.progressSubscribers.delete(subscriber);
  };
  const detach = () => {
    if (detached) return;
    detached = true;
    entry.subscribers.delete(subscriber);
    if (!entry.settled && entry.subscribers.size === 0 && !entry.controller.signal.aborted) {
      entry.controller.abort(
        subscriber.signal?.reason ?? new DOMException("Операцію скасовано", "AbortError"),
      );
    }
  };
  const onAbort = () => {
    detach();
    releaseProgress();
  };
  entry.progressSubscribers.set(subscriber, releaseProgress);
  subscriber.signal?.addEventListener("abort", onAbort, { once: true });
  return awaitWithAbort(entry.promise, subscriber.signal).then(
    (value) => {
      // Extraction is complete, but its background embedding phase may still report progress.
      detach();
      return value;
    },
    (error: unknown) => {
      detach();
      releaseProgress();
      throw error;
    },
  );
}
