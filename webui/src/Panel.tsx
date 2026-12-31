import { useEffect, useState } from "react";
import { api, dayOf, time, type Config, type Girl, type Note, type Slot, type State } from "./api";
import { Brain, Heard, type BrainValue, type Check } from "./Brain";

export type Tab = "chat" | "now" | "memory" | "us" | "log" | "settings";
const TABS: [Tab, string][] = [["chat", "Чат"], ["now", "День"], ["memory", "Память"], ["us", "Вы"], ["log", "Журнал"], ["settings", "Настройки"]];

interface Props {
  girl: Girl; state: State; tab: Tab; setTab: (t: Tab) => void; act: (path: string, body?: unknown) => Promise<void>;
  reload: () => Promise<void>; onTelegram: () => void; onRemoved: () => void;
}

export function Panel(p: Props) {
  const tab = p.tab === "chat" ? "now" : p.tab;
  return (
    <>
      <nav className="tabs" role="tablist">{TABS.map(([id, label]) => <button key={id} role="tab" className={id} aria-selected={p.tab === id || (id === "now" && p.tab === "chat")} data-active={p.tab === id} onClick={() => p.setTab(id)}>{label}</button>)}</nav>
      <section className="panel" role="tabpanel" key={`${p.girl.slug}${tab}`}>
        {tab === "now" && <Now {...p} />}
        {tab === "memory" && <Memory {...p} />}
        {tab === "us" && <Us {...p} />}
        {tab === "log" && <Log {...p} />}
        {tab === "settings" && <Settings {...p} />}
      </section>
    </>
  );
}

function Now({ girl, act, reload, onTelegram }: Props) {
  const { status: s, config } = girl, tz = config.tz, d = s.day, now = Date.now();
  const span = d.end - d.wake;
  const at = (t: number) => `${Math.max(0, Math.min(100, (t - d.wake) / span * 100))}%`;
  const next = d.blocks.filter(b => b.from > now).slice(0, 4);
  const mine = girl.plans.filter(p => p.at > now);
  return (
    <>
      <div className="ribbon" aria-label="Её день">
        {d.blocks.map(b => <i key={b.from} className={b.phone} style={{ left: at(b.from), width: `calc(${(b.to - b.from) / span * 100}% - 2px)` }} title={`${time(b.from, tz)} ${b.what}`} />)}
        <b style={{ left: at(now) }} />
      </div>
      <div className="ends"><span>{time(d.wake, tz)} встала</span><span>{time(d.sleep, tz)} спать</span></div>

      <p className="say">{s.why}{s.mood ? ` Настроение: ${s.mood}.` : ""}</p>
      <div className="actions">
        {!girl.running ? <button onClick={() => void act("start").catch(reload)}>Включить</button> : <>
          <button onClick={() => void act("wake")}>{s.asleep ? "Разбудить" : "Пусть возьмёт телефон"}</button>
          <button onClick={() => void act(s.paused ? "resume" : "pause")}>{s.paused ? "Продолжить" : "Пауза"}</button>
          <button onClick={() => void act("stop")}>Выключить</button>
        </>}
      </div>

      {config.mode === "web" ? (
        <button className="tg-card" onClick={onTelegram}><b>Перенести в Telegram</b><span>Она запомнит всё, о чём вы говорили здесь</span></button>
      ) : <Link girl={girl} onTelegram={onTelegram} />}

      {(next.length > 0 || mine.length > 0) && <h3>Дальше</h3>}
      <ul className="times">
        {next.map(b => <li key={b.from}><time>{time(b.from, tz)}</time>{b.what}</li>)}
        {mine.map(p => <li key={`p${p.id}`} className="plan"><time>{dayOf(p.at, tz) === dayOf(now, tz) ? time(p.at, tz) : dayOf(p.at, tz)}</time><span>напишет тебе: {p.what}</span>
          <button aria-label="Отменить" onClick={() => void api("DELETE", `girls/${encodeURIComponent(girl.slug)}/plans/${p.id}`).then(reload)}>×</button></li>)}
      </ul>
      {d.moments.length > 0 && <><h3>Сегодня случилось</h3><ul className="times">{d.moments.map(m => <li key={m.at}><time>{time(m.at, tz)}</time>{m.what}</li>)}</ul></>}
    </>
  );
}

/** Вся цепочка от модели до ответа: сразу видно, где оборвалось. */
function Link({ girl, onTelegram }: { girl: Girl; onTelegram: () => void }) {
  const s = girl.status, tg = s.telegram;
  const think = girl.feed.findLast(f => f.kind === "llm");
  const wrote = !!girl.messages.findLast(m => m.who === "him"), answered = !!girl.messages.findLast(m => m.who === "her");
  const step = (ok: boolean, title: string, text: string) => <li className={ok ? "ok" : "wait"}><b>{title}</b><span>{text}</span></li>;
  return (
    <div className="linkbox">
      <h3>Связь <button className="quiet" onClick={onTelegram}>Изменить</button></h3>
      <ol>
        {step(girl.running && !s.problem, "Telegram", girl.running ? s.self?.username ? `@${s.self.username} на связи` : "на связи" : s.problem ?? "выключен")}
        {step(!!tg?.owner, "Её человек", tg?.owner ?? (tg?.code ? `пришли ей со своего аккаунта код ${tg.code}` : "тот, кто напишет первым"))}
        {step(!!tg?.owner && wrote, "Твоё сообщение", tg?.owner && wrote ? "дошло" : "ещё не приходило")}
        {step(!!think && answered, "Ответ", think ? `${think.text.replace("Модель ответила", "думала").replace("за ", "")}` : "будет после твоего сообщения")}
      </ol>
    </div>
  );
}

const ABOUT = { him: "О тебе", us: "О вас", me: "О себе" };

function Memory({ girl, reload }: Props) {
  const [text, setText] = useState("");
  const [edit, setEdit] = useState<Note>();
  const url = `girls/${encodeURIComponent(girl.slug)}/notes`;
  return (
    <>
      {girl.portrait && <p className="say">{girl.portrait}</p>}
      <form className="inline" onSubmit={e => { e.preventDefault(); if (text.trim()) void api("POST", url, { about: "him", text }).then(() => { setText(""); return reload(); }); }}>
        <input value={text} onChange={e => setText(e.target.value)} placeholder="Пусть знает, что…" aria-label="Новое воспоминание" /><button disabled={!text.trim()}>Запомнить</button>
      </form>
      {!girl.notes.length && <p className="note">Пока пусто. Она сама записывает важное, когда вы разговариваете.</p>}
      {(["him", "us", "me"] as const).map(about => {
        const notes = girl.notes.filter(n => n.about === about).reverse();
        return notes.length ? (
          <div key={about}><h3>{ABOUT[about]}</h3><ul className="notes">{notes.map(n => (
            <li key={n.id}>{edit?.id === n.id
              ? <input autoFocus value={edit.text} aria-label="Воспоминание" onChange={e => setEdit({ ...edit, text: e.target.value })} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setEdit(undefined); }}
                onBlur={() => { const v = edit.text.trim(); setEdit(undefined); if (v && v !== n.text) void api("PATCH", `${url}/${n.id}`, { text: v }).then(reload); }} />
              : <button className="text" title="Изменить" onClick={() => setEdit(n)}>{n.text}</button>}
              <button aria-label="Забыть" title="Забыть" onClick={() => void api("DELETE", `${url}/${n.id}`).then(reload)}>×</button></li>))}</ul></div>
        ) : null;
      })}
      {girl.diary.length > 0 && <><h3>Её дневник</h3>{girl.diary.map(d => <article className="diary" key={d.day}><time>{dayOf(Date.parse(`${d.day}T12:00:00Z`))}</time><p>{d.text}</p></article>)}</>}
    </>
  );
}

const FEELINGS = [["interest", "Интерес"], ["trust", "Доверие"], ["attraction", "Симпатия"], ["annoyance", "Раздражение"], ["cringe", "Неловкость"]] as const;

function Us({ girl, state, act }: Props) {
  const s = girl.status;
  return (
    <>
      <p className="say">{s.words}</p>
      <dl className="feelings">{FEELINGS.map(([k, label]) => <div key={k} className={k}><dt>{label}</dt><dd><i style={{ width: `${s.score[k]}%` }} /></dd><span>{s.score[k]}</span></div>)}</dl>
      <h3>Где вы сейчас</h3>
      <ol className="path">{state.stages.map(x => <li key={x.id} className={x.id === s.stage.id ? "on" : x.num < s.stage.num && s.stage.num < 9 ? "past" : ""}>
        <button disabled={x.id === s.stage.id} title="Перейти сюда" onClick={() => { if (confirm(`Перейти на стадию «${x.label}»? Чувства начнутся с её обычного уровня, память останется.`)) void act("stage", { stage: x.id }); }}>{x.label}</button></li>)}</ol>
    </>
  );
}

function Log({ girl, act }: Props) {
  return (
    <>
      <div className="actions"><button onClick={() => { if (confirm("Она забудет последние 30 минут, а её сообщения за это время удалятся и в Telegram. Продолжить?")) void act("forget", { minutes: 30 }); }}>Забыть последние 30 минут</button></div>
      {!girl.feed.length && <p className="note">Здесь будет видно каждый шаг: что пришло, сколько думала модель и почему она молчит.</p>}
      <ul className="times feed">{[...girl.feed].reverse().map(f => <li key={f.id} className={f.kind}><time>{time(f.at)}</time><span>{f.text}</span></li>)}</ul>
    </>
  );
}

const PACE = [["life", "Как в жизни", "спит, занята, отвечает, когда взяла телефон"], ["quick", "Побыстрее", "то же самое, но без часов ожидания"], ["instant", "Сразу", "отвечает мгновенно в любое время"]] as const;
const DAYS = [["mon", "пн"], ["tue", "вт"], ["wed", "ср"], ["thu", "чт"], ["fri", "пт"], ["sat", "сб"], ["sun", "вс"]];

function Settings({ girl, state, act, reload, onRemoved }: Props) {
  const url = `girls/${encodeURIComponent(girl.slug)}`;
  const [c, setC] = useState<Config>(girl.config);
  const [persona, setPersona] = useState(girl.persona);
  const [brain, setBrain] = useState<BrainValue>({ presetId: girl.config.llm.presetId, baseURL: girl.config.llm.baseURL ?? "", apiKey: "", model: girl.config.llm.model });
  const [minor, setMinor] = useState(girl.config.minorLlm?.model ?? "");
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [check, setCheck] = useState<Check>();
  const [busy, setBusy] = useState(false);

  const save = async (patch: Record<string, unknown>) => {
    setError("");
    try { await api("PATCH", url, patch); setSaved("Сохранено"); await reload(); } catch (e) { setError((e as Error).message); }
  };
  // каждое поле сохраняется само: кнопку «Сохранить» здесь можно было бы только забыть нажать
  const put = <K extends keyof Config>(k: K, v: Config[K]) => { setC({ ...c, [k]: v }); void save({ [k]: v }); };
  const type = <K extends keyof Config>(k: K, v: Config[K]) => setC({ ...c, [k]: v });
  const blur = (k: keyof Config) => () => { if (JSON.stringify(c[k]) !== JSON.stringify(girl.config[k])) void save({ [k]: c[k] }); };
  useEffect(() => { if (!saved) return; const t = setTimeout(() => setSaved(""), 1800); return () => clearTimeout(t); }, [saved]);
  const style = state.styles.find(x => JSON.stringify(x.profile) === JSON.stringify(c.communication))?.id ?? "";
  const tzs = Intl.supportedValuesOf("timeZone");
  const slots = (v: Slot[]) => put("busySchedule", v);

  const saveBrain = async () => {
    setBusy(true); setError(""); setCheck(undefined);
    const p = state.providers.find(x => x.id === brain.presetId)!;
    const llm = { ...brain, baseURL: brain.baseURL || p.baseURL };
    try {
      setCheck(await api<Check>("POST", "check", { ...llm, from: girl.slug }));
      await save({ llm: { ...llm, proto: p.proto } });
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };

  return (
    <div className="settings">
      <div className="toast" role="status">{error ? <span className="error">{error}</span> : saved}</div>

      <fieldset className="pace"><legend>Темп</legend>{PACE.map(([id, label, hint]) => <label key={id}><input type="radio" name="pace" checked={c.pace === id} onChange={() => put("pace", id)} /><span><b>{label}</b>{hint}</span></label>)}</fieldset>

      <h3>Модель</h3>
      <Brain state={state} value={brain} saved={girl.config.llm} onChange={v => { setCheck(undefined); setBrain(v); }} />
      {check && <Heard name={girl.name} check={check} />}
      <div className="actions"><button disabled={busy || !brain.model} onClick={() => void saveBrain()}>{busy ? <span className="dots">Проверяю</span> : "Проверить и сохранить"}</button></div>
      <label className="field"><span>Модель подешевле для дневника и расписания</span><input value={minor} placeholder="Та же самая" spellCheck={false} onChange={e => setMinor(e.target.value)} onBlur={() => { if (minor !== (girl.config.minorLlm?.model ?? "")) void save({ minorLlm: minor ? { ...girl.config.llm, model: minor } : null }); }} /></label>

      <h3>Кто она</h3>
      <div className="line">
        <label className="field"><span>Имя</span><input value={c.name} maxLength={40} onChange={e => type("name", e.target.value)} onBlur={blur("name")} /></label>
        <label className="field"><span>Возраст</span><input type="number" min={18} max={60} value={c.age} onChange={e => type("age", Number(e.target.value))} onBlur={blur("age")} /></label>
        <label className="field"><span>Язык</span><select value={c.language} onChange={e => put("language", e.target.value)}><option value="ru">Русский</option><option value="uk">Українська</option><option value="en">English</option></select></label>
      </div>
      {([["about", "Характер и жизнь", 8], ["speech", "Как пишет", 6], ["bounds", "Что её обижает", 3]] as const).map(([k, label, rows]) => (
        <label className="field" key={k}><span>{label}</span><textarea rows={rows} value={persona[k]} onChange={e => setPersona({ ...persona, [k]: e.target.value })}
          onBlur={() => { if (persona[k] !== girl.persona[k]) void api("PUT", `${url}/persona`, persona).then(() => { setSaved("Сохранено"); return reload(); }).catch(e => setError(e.message)); }} /></label>
      ))}
      <label className="field"><span>Манера общения</span><select value={style} onChange={e => put("communication", state.styles.find(x => x.id === e.target.value)!.profile)}>{!style && <option value="">Своя</option>}{state.styles.map(x => <option key={x.id} value={x.id}>{x.label}: {x.hint}</option>)}</select></label>
      <label className="field"><span>Как часто оставляет прочитанным: {c.ignoreTendency < 20 ? "почти никогда" : c.ignoreTendency < 50 ? "иногда" : c.ignoreTendency < 75 ? "часто" : "постоянно"}</span>
        <input type="range" min={0} max={100} value={c.ignoreTendency} onChange={e => type("ignoreTendency", Number(e.target.value))} onPointerUp={blur("ignoreTendency")} onKeyUp={blur("ignoreTendency")} /></label>

      <h3>Её время</h3>
      <div className="line">
        <label className="field wide"><span>Часовой пояс, сейчас {time(Date.now(), girl.config.tz)}</span><input list="tz" value={c.tz} onChange={e => type("tz", e.target.value)} onBlur={() => tzs.includes(c.tz) ? blur("tz")() : type("tz", girl.config.tz)} /><datalist id="tz">{tzs.map(t => <option key={t} value={t} />)}</datalist></label>
        <label className="field"><span>Ложится</span><select value={c.sleepFrom} onChange={e => put("sleepFrom", Number(e.target.value))}>{hours}</select></label>
        <label className="field"><span>Встаёт</span><select value={c.sleepTo} onChange={e => put("sleepTo", Number(e.target.value))}>{hours}</select></label>
      </div>
      <div className="slots">{c.busySchedule.map((slot, i) => {
        const set = (patch: Partial<Slot>) => c.busySchedule.map((x, j) => j === i ? { ...x, ...patch } : x);
        return <div className="slot" key={i}>
          <input value={slot.label} aria-label="Чем занята" onChange={e => type("busySchedule", set({ label: e.target.value }))} onBlur={blur("busySchedule")} />
          <input type="time" value={slot.from.padStart(5, "0")} aria-label="С" onChange={e => type("busySchedule", set({ from: e.target.value }))} onBlur={blur("busySchedule")} />
          <input type="time" value={slot.to.padStart(5, "0")} aria-label="До" onChange={e => type("busySchedule", set({ to: e.target.value }))} onBlur={blur("busySchedule")} />
          <button aria-label="Убрать" onClick={() => slots(c.busySchedule.filter((_, j) => j !== i))}>×</button>
          <span className="days">{DAYS.map(([d, label]) => { const days = slot.days ?? DAYS.map(x => x[0]); const on = days.includes(d); return <label key={d}><input type="checkbox" checked={on} onChange={() => { const v = on ? days.filter(x => x !== d) : [...days, d]; if (v.length) slots(set({ days: v })); }} /><span>{label}</span></label>; })}</span>
        </div>;
      })}</div>
      <div className="actions"><button onClick={() => slots([...c.busySchedule, { label: "занята", from: "10:00", to: "14:00" }])}>Добавить занятие</button></div>

      {c.mode !== "web" && <>
        <h3>Кому отвечает</h3>
        <label className="field"><span>Её человек (числовой id)</span><input inputMode="numeric" value={c.ownerId ?? ""} placeholder="тот, кто напишет первым" onChange={e => type("ownerId", Number(e.target.value.replace(/\D/g, "")) || undefined)} onBlur={() => { if (c.ownerId !== girl.config.ownerId) void save({ ownerId: c.ownerId ?? null }); }} /></label>
        <label className="check"><input type="checkbox" checked={c.privacy === "allow-strangers"} onChange={e => put("privacy", e.target.checked ? "allow-strangers" : "owner-only")} /><span>Отвечать и посторонним. Им она не рассказывает про вас, а на прямой вопрос признаётся, что за неё отвечает нейросеть</span></label>
      </>}

      <h3>Профиль</h3>
      <div className="actions">
        <a className="button" href={`/api/${url}/card`} download={`${girl.slug}.json`}>Сохранить карточку характера</a>
        <button onClick={() => { if (confirm("Стереть переписку, память и отношения? Характер и настройки останутся.")) void act("reset"); }}>Начать историю заново</button>
        <button className="danger" onClick={() => { if (confirm(`Удалить ${girl.name}? Папка с ней переедет в .trash внутри данных, её можно будет вернуть.`)) void api("DELETE", url).then(onRemoved); }}>Удалить</button>
      </div>
      <p className="note">girl-agent {state.version}. <a href="https://t.me/GirlAgentNews" target="_blank" rel="noreferrer">Новости</a>, <a href="https://t.me/GirlAgentChat" target="_blank" rel="noreferrer">чат</a>, <a href="https://docs.girl-agent.com" target="_blank" rel="noreferrer">документация</a></p>
    </div>
  );
}

const hours = Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>);
