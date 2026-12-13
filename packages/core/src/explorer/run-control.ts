/** Shared pause/stop state for long-running exploration loops. */
export class RunControl {
  private paused = false;
  private stopped = false;

  constructor(private pollMs = 500) {}

  get isStopped(): boolean {
    return this.stopped;
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
  }

  stop(): void {
    this.stopped = true;
    this.paused = false;
  }

  async waitWhilePaused(): Promise<void> {
    while (this.paused && !this.stopped) {
      await new Promise((r) => setTimeout(r, this.pollMs));
    }
  }
}
