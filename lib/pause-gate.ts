/**
 * A point that work can wait at while paused.
 * `wait()` returns immediately when running, and blocks while paused until
 * `resume()` (or `release()`, used for cancelling) is called.
 */
export class PauseGate {
  #paused = false;
  #waiters: (() => void)[] = [];

  get paused(): boolean {
    return this.#paused;
  }

  pause(): void {
    this.#paused = true;
  }

  resume(): void {
    this.#paused = false;
    this.#flush();
  }

  /** Wakes every waiter without resuming, so they can notice a cancel. */
  release(): void {
    this.#flush();
  }

  async wait(shouldStop: () => boolean = () => false): Promise<void> {
    while (this.#paused && !shouldStop()) {
      await new Promise<void>((resolve) => this.#waiters.push(resolve));
    }
  }

  #flush(): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const resolve of waiters) resolve();
  }
}
