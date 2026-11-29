type Handler = { handle(events: never): Promise<void> };

export function trackHandling(targets: Handler[]) {
  const pending: Promise<unknown>[] = [];
  for (const target of targets) {
    const original = target.handle.bind(target);
    target.handle = events => {
      const run = original(events);
      pending.push(run);
      return run;
    };
  }
  return {
    async settle(): Promise<void> {
      while (pending.length > 0) {
        await Promise.allSettled(pending.splice(0));
      }
    },
  };
}
