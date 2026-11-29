export class FailureQueue<Kind extends string> {
  private readonly queue: Kind[] = [];

  get pending(): number {
    return this.queue.length;
  }

  failNext(kind: Kind, times = 1): void {
    for (let i = 0; i < times; i++) {
      this.queue.push(kind);
    }
  }

  take(): Kind | undefined {
    return this.queue.shift();
  }

  clearFailures(): void {
    this.queue.length = 0;
  }
}
