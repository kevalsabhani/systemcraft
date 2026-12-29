// How much of the server one person and one network address may use.
import { isIPv6 } from "node:net";

/** What a limit is counted for. An IPv4 address is one home or office. With IPv6 each home gets a whole network (/64)
 *  and can use a new address for every request, so the network is counted. */
export function networkOf(ip: string): string {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4) return v4;
  const bare = ip.split("%")[0];
  if (!isIPv6(bare)) return ip;
  const [head, tail] = bare.toLowerCase().split("::"), first = head ? head.split(":") : [], last = tail ? tail.split(":") : [];
  const groups = tail === undefined ? first : [...first, ...Array<string>(Math.max(0, 8 - first.length - last.length)).fill("0"), ...last];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** Per-key token bucket: `perMin` a minute, bursts up to `burst`. */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();
  constructor(private perMin: number, private now: () => number = Date.now, private burst = perMin) {}
  private bucket(key: string) {
    const t = this.now(), b = this.buckets.get(key) ?? { tokens: this.burst, at: t };
    b.tokens = Math.min(this.burst, b.tokens + ((t - b.at) / 60_000) * this.perMin);
    b.at = t;
    // the most recently used last, so that the oldest goes first when there are too many
    this.buckets.delete(key);
    this.buckets.set(key, b);
    if (this.buckets.size > 100_000) { const first = this.buckets.keys().next().value; if (first !== undefined) this.buckets.delete(first); }
    return b;
  }
  /** `cost`: how many ordinary requests this one is worth */
  take(key: string, cost = 1): boolean {
    if (!(this.perMin > 0)) return true;
    const b = this.bucket(key), c = Math.min(cost, this.burst);
    if (b.tokens < c) return false;
    b.tokens -= c;
    return true;
  }
  /** Is anything left? For use whose cost is known only afterwards. */
  open(key: string): boolean { return !(this.perMin > 0) || this.bucket(key).tokens > 0; }
  /** Count what was used, also past the limit: the rest is waited for. */
  charge(key: string, cost: number): void { if (this.perMin > 0) this.bucket(key).tokens -= cost; }
}

/** Requests in progress: on the whole server, for one person and from one address. */
export class InProgress {
  total = 0;
  private by = new Map<string, number>();
  constructor(private max: { server: number; person: number; address: number }) {}
  /** Which limit is full, or what to call when the work has ended. */
  enter(person: string, address: string): "server" | "person" | "address" | (() => void) {
    const p = `person ${person}`, a = `address ${address}`, n = (k: string) => this.by.get(k) ?? 0;
    if (n(p) >= this.max.person) return "person";
    if (n(a) >= this.max.address) return "address";
    if (this.total >= this.max.server) return "server";
    const add = (by: number) => { this.total += by; for (const k of [p, a]) { const v = n(k) + by; if (v > 0) this.by.set(k, v); else this.by.delete(k); } };
    add(1);
    let open = true;
    return () => { if (open) { open = false; add(-1); } };
  }
}
