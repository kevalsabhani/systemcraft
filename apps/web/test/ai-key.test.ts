// The person's API key in the browser: for this tab unless they choose otherwise, sent only with AI requests to this
// app's own server, never on a page without HTTPS, and never in a link, an export or the app's state.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sampleW1 } from "@systemcraft/engine";
import { aiChoices, aiHeaders, canSendKey, isRemembered, keyHint, keyProblem, rememberKey, removeKey, saveChoices, saveKey } from "../src/aiKey";
import { api } from "../src/api";
import { encodeArch, getState } from "../src/store";

const KEY = "sk-ant-api03-0123456789abcdef-3f9a";
class Box { private m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, v); } removeItem(k: string) { this.m.delete(k); } all() { return [...this.m.values()].join(); } }
let tab: Box, device: Box;
beforeEach(() => { tab = new Box(); device = new Box(); vi.stubGlobal("sessionStorage", tab); vi.stubGlobal("localStorage", device); vi.stubGlobal("window", { isSecureContext: true }); });
afterEach(() => { removeKey(); vi.unstubAllGlobals(); });

describe("where the key is kept", () => {
  it("in this tab only, unless the person asks to remember it", () => {
    saveKey(` ${KEY} `, false);
    expect(tab.all()).toBe(KEY); expect(device.all()).not.toContain(KEY); expect(isRemembered()).toBe(false);
    rememberKey(true);
    expect(device.all()).toContain(KEY); expect(tab.all()).toBe(""); expect(isRemembered()).toBe(true);
    rememberKey(false); expect(device.all()).not.toContain(KEY); expect(aiHeaders()["x-ai-key"]).toBe(KEY);
    removeKey(); expect(tab.all() + device.all()).not.toContain(KEY); expect(aiHeaders()).toEqual({}); expect(keyHint()).toBeNull();
  });
  it("a browser that stores nothing keeps it until the page is reloaded", () => {
    const no = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } };
    vi.stubGlobal("sessionStorage", no); vi.stubGlobal("localStorage", no);
    saveKey(KEY, true); expect(aiHeaders()["x-ai-key"]).toBe(KEY); removeKey(); expect(aiHeaders()).toEqual({});
  });
  it("shows only its end, and stays out of the state, links and settings", () => {
    saveKey(KEY, true); saveChoices({ model: "claude-opus-5-6", dailyUsd: 2 });
    expect(keyHint()).toBe("sk-ant-…3f9a"); expect(getState().hasAiKey).toBe(true);
    expect(JSON.stringify(getState())).not.toContain(KEY.slice(0, 20)); expect(encodeArch(sampleW1())).not.toContain(KEY);
    expect(device.getItem("systemcraft.ai.choices")).toBe('{"model":"claude-opus-5-6","dailyUsd":2}');
  });
});

describe("where the key goes", () => {
  const sent: { url: string; headers: Record<string, string> }[] = [];
  beforeEach(() => { sent.length = 0; vi.stubGlobal("fetch", async (url: string, o: { headers: Record<string, string> }) => { sent.push({ url, headers: o.headers }); return new Response("{}", { status: 200, headers: { "content-type": "application/json" } }); }); });
  it("with AI requests, together with the model and the daily limit, and with nothing else", async () => {
    saveKey(KEY, false); saveChoices({ model: "claude-opus-5-6", dailyUsd: 2.5 });
    await api.advisor(sampleW1(), "Is it safe?"); await api.draft("A shop"); await api.constraints(sampleW1(), "Keep it"); await api.testKey("", "claude-sonnet-5-6");
    expect(sent.map((s) => s.headers["x-ai-key"])).toEqual([KEY, KEY, KEY, KEY]);
    expect(sent[0].headers).toMatchObject({ "x-ai-model": "claude-opus-5-6", "x-ai-daily-usd": "2.5" }); expect(sent[3].headers["x-ai-model"]).toBe("claude-sonnet-5-6");
    sent.length = 0;
    await api.health(); await api.me(); await api.aiSpend(); await api.projects(); await api.report(sampleW1(), []); await api.aiRun("air_1");
    expect(sent).toHaveLength(6); expect(JSON.stringify(sent)).not.toContain(KEY);
  });
  it("tests a typed key before it is saved", async () => {
    await api.testKey(KEY, ""); expect(sent[0].headers["x-ai-key"]).toBe(KEY); expect(sent[0].headers["x-ai-model"]).toBeUndefined(); expect(keyHint()).toBeNull();
  });
  it("never from a page without HTTPS", () => {
    saveKey(KEY, false); vi.stubGlobal("window", { isSecureContext: false });
    expect(canSendKey()).toBe(false); expect(aiHeaders()).toEqual({}); expect(aiHeaders({ key: KEY, model: "" })).toEqual({});
  });
});

describe("what a person types", () => {
  it("says what is wrong with a key, without repeating it", () => {
    expect(keyProblem(` ${KEY}\n`)).toBeNull(); expect(keyProblem("")).toMatch(/Enter/);
    for (const bad of ["sk-ant", "two words in one key", "“sk-ant-api03-0123456789”"]) { expect(keyProblem(bad), bad).toMatch(/does not look like/); expect(keyProblem(bad)).not.toContain(bad); }
  });
  it("falls back to $5 a day when the saved choices cannot be read", () => {
    for (const bad of ["", "{", '{"dailyUsd":"5"}', '{"dailyUsd":-1}']) { device.setItem("systemcraft.ai.choices", bad); expect(aiChoices().dailyUsd, bad).toBe(5); }
  });
});
