import { useEffect, useState } from "react";
import { api, hourOf, type Girl, type State } from "./api";
import { Brain, Heard, type BrainValue, type Check } from "./Brain";
import { isDark, Scene } from "./Scene";

const STAGES = [["met-irl-got-tg", "Только познакомились"], ["tg-given-cold", "Она холодная"], ["convinced", "Болтаете каждый день"], ["dating-early", "Начали встречаться"]];

export function Onboarding({ state, onDone, onClose }: { state: State; onDone: (g: Girl) => void; onClose?: () => void }) {
  const [who, setWho] = useState(state.characters[0].id);
  const [own, setOwn] = useState({ name: "", age: "", description: "", language: "ru", style: "normal" });
  const [stage, setStage] = useState(STAGES[0][0]);
  const [step, setStep] = useState<"who" | "brain">("who");
  const known = state.known[0];
  const [brain, setBrain] = useState<BrainValue>(() => {
    const p = state.providers.find(x => x.id === known?.presetId) ?? state.providers[0];
    return { presetId: p.id, baseURL: "", apiKey: "", model: known?.model ?? p.defaultModel, from: known?.slug };
  });
  const [local, setLocal] = useState<{ id: string; name: string; models: string[] }[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [check, setCheck] = useState<Check>();
  const c = state.characters.find(x => x.id === who);
  const name = c?.name ?? (own.name || "Она");

  // модель на этом компьютере нашлась сама: ключ и настройки не нужны
  useEffect(() => {
    for (const p of state.providers.filter(x => x.local)) {
      api<{ models: string[] }>("POST", "models", { presetId: p.id, baseURL: p.baseURL }).then(r => { if (r.models.length) setLocal(l => [...l, { id: p.id, name: p.name, models: r.models }]); }).catch(() => {});
    }
  }, []);

  const start = async (skipCheck = false) => {
    setError("");
    const p = state.providers.find(x => x.id === brain.presetId)!;
    const llm = { ...brain, baseURL: brain.baseURL || p.baseURL };
    if (!p.local && !p.custom && !brain.apiKey && !brain.from) {
      setError(`Вставь ключ ${p.name}, без него модель не ответит.`);
      return document.querySelector<HTMLInputElement>("input[type=password]")?.focus();
    }
    try {
      if (!skipCheck) {
        setBusy("Спрашиваю у модели, как у неё дела");
        const r = await api<Check>("POST", "check", llm);
        setCheck(r);
        if (r.warn) return setBusy("");
      }
      setBusy(c ? "Она берёт телефон" : "Придумываю, кто она и как пишет");
      onDone(await api<Girl>("POST", "girls", { character: c?.id, ...(c ? {} : { ...own, nationality: own.language === "uk" ? "UA" : "RU" }), stage, llm }));
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy("");
  };

  const hour = hourOf(Date.now()), month = new Date().getMonth();
  return (
    <div className="onb" data-dark={isDark(hour)}>
      <div className="onb-scene"><Scene slug={who} hour={hour} asleep={false} home online winter={month === 11 || month < 2} /></div>
      <div className="onb-body">
        {onClose && <button className="quiet back" onClick={onClose}>Вернуться</button>}
        {step === "who" ? (
          <form onSubmit={e => { e.preventDefault(); setStep("brain"); }}>
            <h1>С кем познакомимся?</h1>
            <div className="cast" role="radiogroup" aria-label="Кто она">
              {state.characters.map(x => (
                <button type="button" role="radio" aria-checked={who === x.id} key={x.id} className={who === x.id ? "on" : ""} onClick={() => setWho(x.id)}>
                  <b>{x.name}, {x.age}</b><span>{x.tagline}</span>
                </button>
              ))}
              <button type="button" role="radio" aria-checked={who === "own"} className={who === "own" ? "on" : ""} onClick={() => setWho("own")}><b>Другая</b><span>Опиши своими словами, остальное придумается</span></button>
            </div>
            {c ? (
              <div className="voice" key={c.id}>{c.sample.slice(0, 4).map((t, i) => <div className="bubble" key={t} style={{ animationDelay: `${i * 90}ms` }}>{t}</div>)}</div>
            ) : (
              <div className="own">
                <label className="field"><span>Какая она</span><textarea rows={4} autoFocus value={own.description} onChange={e => setOwn({ ...own, description: e.target.value })} placeholder="Например: ветеринар из Самары, говорит с животными чаще, чем с людьми, обожает хорроры и спорить" /></label>
                <div className="line">
                  <label className="field"><span>Имя</span><input value={own.name} maxLength={40} placeholder="Придумается" onChange={e => setOwn({ ...own, name: e.target.value })} /></label>
                  <label className="field"><span>Возраст</span><input type="number" min={18} max={60} value={own.age} placeholder="от 18" onChange={e => setOwn({ ...own, age: e.target.value })} /></label>
                  <label className="field"><span>Язык</span><select value={own.language} onChange={e => setOwn({ ...own, language: e.target.value })}><option value="ru">Русский</option><option value="uk">Українська</option><option value="en">English</option></select></label>
                  <label className="field"><span>Манера</span><select value={own.style} onChange={e => setOwn({ ...own, style: e.target.value })}>{state.styles.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
                </div>
              </div>
            )}
            <fieldset className="seg"><legend>Вы уже</legend>{STAGES.map(([id, label]) => <label key={id}><input type="radio" name="stage" checked={stage === id} onChange={() => setStage(id)} /><span>{label}</span></label>)}</fieldset>
            <button className="go big">Дальше</button>
          </form>
        ) : (
          <form onSubmit={e => { e.preventDefault(); void start(!!check?.warn); }}>
            <button type="button" className="quiet back" onClick={() => { setStep("who"); setCheck(undefined); setError(""); }}>Назад</button>
            <h1>Чем она будет думать?</h1>
            {local.length > 0 && (
              <div className="found">{local.map(l => <button type="button" key={l.id} className={brain.presetId === l.id ? "on" : ""} onClick={() => { setCheck(undefined); setBrain({ presetId: l.id, baseURL: "", apiKey: "", model: l.models[0] }); }}>
                <b>{l.name} уже запущен</b><span>Бесплатно, моделей: {l.models.length}</span></button>)}</div>
            )}
            <Brain state={state} value={brain} onChange={v => { setCheck(undefined); setError(""); setBrain(v); }} />
            {check && <Heard name={name} check={check} />}
            {error && <p className="error" role="alert">{error}</p>}
            <button className="go big" disabled={!!busy || !brain.model}>{busy ? <span className="dots">{busy}</span> : check?.warn ? "Всё равно начать" : "Начать разговор"}</button>
            <p className="note">Переписка и ключ остаются на этом компьютере. Telegram можно подключить потом.</p>
          </form>
        )}
      </div>
    </div>
  );
}
