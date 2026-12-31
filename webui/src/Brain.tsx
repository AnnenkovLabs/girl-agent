import { useEffect, useRef, useState } from "react";
import { api, type LLM, type Provider, type State } from "./api";

export interface BrainValue { presetId: string; baseURL: string; apiKey: string; model: string; from?: string }

/** Выбор модели: провайдер, ключ и живой список. Один и тот же и при знакомстве, и в настройках. */
export function Brain({ state, value, onChange, saved }: { state: State; value: BrainValue; onChange: (v: BrainValue) => void; saved?: LLM }) {
  const p = state.providers.find(x => x.id === value.presetId)!;
  const [models, setModels] = useState<string[]>([]);
  const [status, setStatus] = useState<{ busy?: boolean; error?: string }>({});
  const latest = useRef(value);
  latest.current = value;
  const hasKey = !!value.apiKey || (!!value.from && state.known.some(k => k.slug === value.from && k.presetId === value.presetId)) || (saved?.hasKey && saved.presetId === value.presetId);
  const ready = p.local || p.custom ? !!(value.baseURL || p.baseURL) : hasKey;

  useEffect(() => {
    setModels([]);
    if (!ready) return setStatus({});
    const stop = new AbortController();
    const t = setTimeout(async () => {
      setStatus({ busy: true });
      try {
        const r = await api<{ models: string[] }>("POST", "models", { ...value, baseURL: value.baseURL || p.baseURL, from: value.from }, stop.signal);
        setModels(r.models); setStatus({});
        const v = latest.current;
        if (r.models.length && !r.models.includes(v.model)) onChange({ ...v, model: r.models.includes(p.defaultModel) ? p.defaultModel : p.local || !v.model ? suggest(r.models)[0] : v.model });
      } catch (e) {
        if (!stop.signal.aborted) setStatus({ error: (e as Error).message });
      }
    }, 450);
    return () => { clearTimeout(t); stop.abort(); };
  }, [value.presetId, value.baseURL, value.apiKey, ready]);

  const pick = (x: Provider) => onChange({ presetId: x.id, baseURL: "", apiKey: "", model: x.defaultModel, from: state.known.find(k => k.presetId === x.id)?.slug });
  return (
    <div className="brain">
      <label className="field"><span>Провайдер</span>
        <select value={value.presetId} onChange={e => pick(state.providers.find(x => x.id === e.target.value)!)}>
          <optgroup label="В интернете">{state.providers.filter(x => !x.local && !x.custom).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>
          <optgroup label="На этом компьютере">{state.providers.filter(x => x.local).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>
          <optgroup label="Свой сервер">{state.providers.filter(x => x.custom).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>
        </select>
        <small>{p.hint}.</small>
      </label>
      {(p.custom || p.local) && (
        <label className="field"><span>Адрес</span>
          <input value={value.baseURL} placeholder={p.baseURL ?? "http://localhost:5001/v1"} onChange={e => onChange({ ...value, baseURL: e.target.value.trim() })} spellCheck={false} />
        </label>
      )}
      {!p.local && (
        <label className="field"><span>Ключ{p.custom ? " (если нужен)" : ""}</span>
          <input type="password" autoComplete="off" value={value.apiKey} placeholder={hasKey ? "Уже сохранён, можно не вводить" : "Вставь сюда ключ API"} onChange={e => onChange({ ...value, apiKey: e.target.value.trim() })} spellCheck={false} />
          {p.keyUrl && !hasKey && <small><a href={p.keyUrl} target="_blank" rel="noreferrer">Где взять ключ</a></small>}
        </label>
      )}
      <label className="field"><span>Модель</span>
        <input list="models" value={value.model} disabled={!ready} placeholder={status.busy ? "Смотрю, что есть…" : ready ? "Выбери из списка" : "Сначала ключ"} onChange={e => onChange({ ...value, model: e.target.value })} spellCheck={false}
          onFocus={e => e.target.select()} />
        <datalist id="models">{models.map(m => <option key={m} value={m} />)}</datalist>
        {models.length > 0 && !models.includes(value.model) && <span className="chips">{suggest(models).map(m => <button type="button" key={m} onClick={() => onChange({ ...value, model: m })}>{m}</button>)}</span>}
        {p.local && ready && !status.busy && !status.error && !models.length && <small>Сервер отвечает, но моделей нет. Скачай любую, например qwen3 или gemma3.</small>}
        {status.error && <small className="error">{status.error}</small>}
      </label>
    </div>
  );
}

function suggest(models: string[]): string[] {
  const good = /sonnet-5|gpt-5|gemini-[3-9].*flash|deepseek-chat|deepseek-v|grok-[4-9]|mistral-large|qwen3|llama-[4-9]/i;
  return [...models.filter(m => good.test(m)), ...models].filter((m, i, a) => a.indexOf(m) === i).slice(0, 4);
}

export interface Check { text: string; seconds: number; warn?: string }

export function Heard({ name, check }: { name: string; check: Check }) {
  return (
    <div className="heard" role="status">
      <div className="bubble">{check.text}</div>
      <small>{name} ответила за {check.seconds} с.{check.warn ? ` ${check.warn}` : ""}</small>
    </div>
  );
}
