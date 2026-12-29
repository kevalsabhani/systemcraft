// One piece of engine work for one person: how much processor time it may use, and whether anyone still waits for it.
// The engine's long searches pause every few milliseconds (breathe), and that is where both are looked at.
import { AsyncLocalStorage } from "node:async_hooks";

/** The work passed its limit of processor time. */
export class TooMuchWork extends Error { constructor() { super("Too much work."); } }
/** Whoever asked has gone, or asked to stop. */
export class Stopped extends Error { constructor() { super("Stopped."); } }

/** Processor time of this thread, in ms. Node before 22 cannot say; the clock is close, unless the machine is overloaded. */
const threadCpu = (process as { threadCpuUsage?: () => { user: number; system: number } }).threadCpuUsage?.bind(process);
const cpuMs = (): number => { if (!threadCpu) return performance.now(); const u = threadCpu(); return (u.user + u.system) / 1000; };

export class Turn {
  stopped = false;
  private used = 0;
  private since = cpuMs();
  private running = true;
  constructor(private limitMs = Infinity) {}
  /** processor time so far, in ms: what the thread used between two pauses, as nothing else runs on it then */
  get usedMs(): number { return this.used + (this.running ? cpuMs() - this.since : 0); }
  pause(): void { this.used = this.usedMs; this.running = false; }
  resume(): void { this.since = cpuMs(); this.running = true; }
  check(): void {
    if (this.stopped) throw new Stopped();
    if (this.usedMs > this.limitMs) throw new TooMuchWork();
  }
}

const current = new AsyncLocalStorage<Turn>();
export const inTurn = <T>(turn: Turn, work: () => T): T => current.run(turn, work);

/** Wait for something that uses no processor time here, such as the AI provider. */
export async function waiting<T>(what: () => Promise<T>): Promise<T> {
  const t = current.getStore();
  t?.pause();
  try { return await what(); } finally { t?.resume(); }
}

let breathedAt = 0;
/** Called often by long work: ends it when it must not go on, and lets others in when it has been at work for a few
 *  milliseconds without a pause. */
export async function breathe(): Promise<void> {
  const t = current.getStore();
  t?.check();
  if (performance.now() - breathedAt < 8) return;
  t?.pause();
  await new Promise<void>((r) => setImmediate(r));
  breathedAt = performance.now();
  t?.resume();
}
