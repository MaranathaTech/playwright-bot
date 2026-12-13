import { describe, it, expect, vi, afterEach } from 'vitest';
import { RunControl } from '../explorer/run-control.js';

afterEach(() => { vi.useRealTimers(); });

describe('RunControl', () => {
  it('starts running', () => {
    expect(new RunControl().isStopped).toBe(false);
  });

  it('waitWhilePaused resolves immediately when not paused', async () => {
    await expect(new RunControl().waitWhilePaused()).resolves.toBeUndefined();
  });

  it('waitWhilePaused blocks until resume', async () => {
    vi.useFakeTimers();
    const control = new RunControl(50);
    control.pause();
    let resumed = false;
    const waiting = control.waitWhilePaused().then(() => { resumed = true; });
    await vi.advanceTimersByTimeAsync(500);
    expect(resumed).toBe(false);
    control.resume();
    await vi.advanceTimersByTimeAsync(50);
    await waiting;
    expect(resumed).toBe(true);
  });

  it('stop releases a paused waiter and stays stopped', async () => {
    vi.useFakeTimers();
    const control = new RunControl(50);
    control.pause();
    const waiting = control.waitWhilePaused();
    control.stop();
    await vi.advanceTimersByTimeAsync(50);
    await waiting;
    expect(control.isStopped).toBe(true);
  });

  it('returns at once when stopped before waiting', async () => {
    const control = new RunControl(10_000);
    control.pause();
    control.stop();
    await expect(control.waitWhilePaused()).resolves.toBeUndefined();
  });
});
