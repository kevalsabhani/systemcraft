// AI settings: the person's own API key, the model, and what their AI requests may cost a day.
import { useEffect, useState } from "react";
import type { AiSpend, KeyTest } from "@systemcraft/shared";
import { api, errorText } from "../api";
import { aiChoices, canSendKey, isRemembered, keyHint, keyProblem, rememberKey, removeKey, saveChoices, saveKey } from "../aiKey";
import { Help } from "../help";
import { Button, ErrorNote, InfoNote, Modal, NumInput, Select, Toggle } from "../components/ui";
import { setState, toast, useStore } from "../store";

const CONSOLE = "https://platform.claude.com/settings/keys";
const usd = (n: number) => `$${n.toFixed(2)}`;

export function AiSettings() {
  const open = useStore((s) => s.aiSettingsOpen);
  return open ? <Dialog /> : null;
}

function Dialog() {
  const server = useStore((s) => s.server);
  const llm = server.status === "online" ? server.health.llm : null;
  const [saved, setSaved] = useState(keyHint());
  const [typed, setTyped] = useState("");
  const [remember, setRemember] = useState(isRemembered());
  const [choices, setChoices] = useState(aiChoices());
  const [test, setTest] = useState<KeyTest | "busy" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [spend, setSpend] = useState<AiSpend | null>(null);
  useEffect(() => { void api.aiSpend().then(setSpend, () => {}); }, []);
  const close = () => setState({ aiSettingsOpen: false });

  const models = llm?.models ?? [];
  const model = models.find((m) => m.id === choices.model) ?? models[0];
  const safe = canSendKey(), typing = !saved;
  /** the typed key if there is one, once it can be one */
  const usable = (): boolean => { const p = typing ? keyProblem(typed) : null; setError(p); return !p; };

  const tryKey = async () => {
    if (!usable()) return;
    setTest("busy");
    try { setTest(await api.testKey(typing ? typed : "", model?.id ?? "")); } catch (e) { setTest(null); setError(errorText(e)); }
  };
  const save = () => {
    if (typing && typed.trim() !== "") { if (!usable()) return; saveKey(typed, remember); } else if (!typing && remember !== isRemembered()) rememberKey(remember);
    saveChoices({ model: model?.id ?? choices.model, dailyUsd: choices.dailyUsd });
    toast("AI settings saved."); close();
  };

  return (
    <Modal open onClose={close} title="AI settings">
      <form className="space-y-4 px-1" autoComplete="off" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <p className="text-sm text-slate-600">Add your own Anthropic API key to get answers written by AI. Anthropic bills you for what you use. Without a key, everything else works and answers are built by code.</p>
        {llm?.mode === "off" && <InfoNote tone="amber">AI is paused on this server for now. Your settings are kept.</InfoNote>}
        {!safe && <InfoNote tone="amber">This page has no secure connection (HTTPS), so an API key cannot be used here: others on the network could read it.</InfoNote>}

        <div>
          <div className="mb-1 flex items-center text-xs font-medium text-slate-700">
            <label htmlFor="ai-key">Anthropic API key</label>
            <Help topic="key" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {typing
              ? <input id="ai-key" type="password" autoComplete="off" spellCheck={false} data-1p-ignore data-lpignore="true" disabled={!safe} value={typed} placeholder="sk-ant-…" aria-invalid={!!error} aria-describedby={error ? "ai-key-error" : "ai-key-use"}
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-200/60 disabled:opacity-60 aria-invalid:border-rose-500"
                  onChange={(e) => { setTyped(e.target.value); setTest(null); setError(null); }} />
              : <input id="ai-key" readOnly value={saved ?? ""} className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-sm text-slate-700" />}
            <Button onClick={() => void tryKey()} disabled={!safe || test === "busy" || !llm || (typing && !typed.trim())}>{test === "busy" ? "Testing…" : "Test key"}</Button>
            {!typing && <Button variant="danger" onClick={() => { removeKey(); setSaved(null); setTyped(""); setTest(null); setRemember(false); toast("API key removed from this browser."); }}>Remove</Button>}
          </div>
          <div role="status" className="text-xs">
            {test && test !== "busy" && (test.ok
              ? <p className="mt-1.5 font-medium text-emerald-700">The key works with {model?.name ?? "this model"}. This test costs nothing and does not check your credit.</p>
              : <p className="mt-1.5 font-medium text-rose-700">{test.notice.message}</p>)}
          </div>
          {error && <div id="ai-key-error" className="mt-1.5"><ErrorNote>{error}</ErrorNote></div>}
          <p id="ai-key-use" className="mt-1.5 text-xs leading-relaxed text-slate-600">
            Your key stays in this browser. It is sent only with your AI requests, through this server to <b className="font-medium">{llm?.keyGoesTo ?? "the AI provider"}</b>, and this server never stores or logs it.{" "}
            {typing && <a className="font-medium text-indigo-700 underline underline-offset-2" href={CONSOLE} target="_blank" rel="noreferrer">Get a key from Anthropic</a>}
          </p>
          <div className="mt-2 flex items-center">
            <Toggle label="Remember on this device" checked={remember} onChange={setRemember} />
            <Help topic="remember" />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <div className="mb-1 flex items-center text-xs font-medium text-slate-700">Model
              <Help topic={models.length > 1 ? "model" : "oneModel"} />
            </div>
            <Select className="w-full" value={model?.id ?? ""} disabled={!models.length} ariaLabel="Model" onChange={(id) => { setChoices({ ...choices, model: id }); setTest(null); }} options={models.map((m) => ({ value: m.id, label: m.name }))} />
            {model && <p className="mt-1 text-xs text-slate-600">{usd(model.inputUsdPerMTok)} in, {usd(model.outputUsdPerMTok)} out, per million tokens</p>}
          </div>
          <div>
            <div className="mb-1 flex items-center text-xs font-medium text-slate-700">Daily limit, in dollars
              <Help topic="dailyLimit" />
            </div>
            <NumInput label="Daily limit" min={0} max={10_000} value={choices.dailyUsd} onChange={(v) => { if (v !== undefined) setChoices({ ...choices, dailyUsd: v }); }} />
            {spend && spend.ledger !== "unavailable" && <p className="mt-1 text-xs text-slate-600">Used today: about {usd(spend.today.usd)}</p>}
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" variant="primary">Save</Button>
        </div>
      </form>
    </Modal>
  );
}
