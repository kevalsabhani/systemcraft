// What the canvas does when a part goes, comes back or is added, and the figures that are compared.
import { beforeEach, describe, expect, it } from "vitest";
import { clone, runEngine, sampleW1 } from "@systemcraft/engine";
import { addEdge, addNode, getState, loadArch, removeElements, select, undo } from "../src/store";
import { billedLess, gapOf, plainEdges, unusedParts } from "../src/format";

beforeEach(() => loadArch(sampleW1()));
const pause = () => new Promise((r) => setTimeout(r, 700)); // outside the window in which edits count as one

describe("deleting a part in the middle", () => {
  it("connects around a cache, and one undo brings it back", async () => {
    await pause();
    removeElements(["cache1"], []);
    expect(runEngine(getState().arch).nodes.find((n) => n.nodeId === "db1")!.totalRps.value).toBe(1000);
    expect(getState().toast?.text).toMatch(/connected Booking API to Bookings database/);
    undo();
    expect(getState().arch.nodes.some((n) => n.id === "cache1")).toBe(true);
  });
  it("offers the connection around a service, and says that the design is not whole", () => {
    removeElements(["api1"], []);
    expect(getState().toast?.actions?.map((x) => x.label)[0]).toMatch(/^Connect Public load balancer to /);
    expect(gapOf(runEngine(getState().arch))?.title).toBe("Public load balancer has no outgoing connection");
  });
});

it("undo closes the panel of a part it takes away", async () => {
  await pause();
  addNode("compute");
  const id = getState().arch.nodes.at(-1)!.id;
  select({ kind: "node", id });
  undo();
  expect([getState().selection, getState().tab]).toEqual([null, "results"]);
});

describe("adding parts", () => {
  it("gives each its own name", () => {
    addNode("compute"); addNode("compute");
    expect(getState().arch.nodes.slice(-2).map((n) => n.label)).toEqual(["Compute", "Compute 2"]);
  });
  it("a connection out of a queue is work done later", () => {
    addNode("message_queue"); addNode("compute");
    const [q, w] = getState().arch.nodes.slice(-2).map((n) => n.id);
    addEdge("api1", q); addEdge(q, w);
    expect(getState().arch.edges.slice(-2).map((e) => e.mode)).toEqual(["sync", "async"]);
  });
});

describe("the figures beside each other", () => {
  it("knows when a peak only costs less because it is billed by the hour", () => {
    const today = sampleW1();
    today.workload.rps = 300; // two of the five copies would do between peaks
    const peak = clone(today);
    peak.workload.peakMultiplier = 3;
    expect(billedLess(runEngine(today), runEngine(peak))).toBe(true);
    expect(billedLess(runEngine(today), runEngine(today))).toBe(false);
  });
  it("counts a part no request reaches", () => {
    addNode("cache");
    expect(unusedParts(runEngine(getState().arch)).map((n) => n.label)).toEqual(["In-Memory Cache"]);
    expect(gapOf(runEngine(sampleW1()))).toBeNull();
  });
  it("names a connection by its two parts", () => {
    expect(plainEdges("Edge api1~db1 has no ratio", sampleW1().nodes)).toBe("The connection from Booking API to Bookings database has no ratio");
  });
});
