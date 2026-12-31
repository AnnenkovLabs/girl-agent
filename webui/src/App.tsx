import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError, hourOf, time, type Girl, type Message, type State } from "./api";
import { Chat } from "./Chat";
import { Onboarding } from "./Onboarding";
import { Panel, type Tab } from "./Panel";
import { isDark, Scene } from "./Scene";
import { Telegram } from "./Telegram";

export function App() {
  const [state, setState] = useState<State>();
  const [slug, setSlug] = useState(() => decodeURIComponent(location.hash.slice(1)));
  const [girl, setGirl] = useState<Girl>();
  const [typing, setTyping] = useState(false);
  const [locked, setLocked] = useState(false);
  const [offline, setOffline] = useState(false);
  const [creating, setCreating] = useState(false);
  const [telegram, setTelegram] = useState(false);
  const [tab, setTab] = useState<Tab>("chat");
  const [, tick] = useState(0);
  const current = useRef(slug);
  current.current = slug;

  const loadState = useCallback(async () => {
    try {
      const s = await api<State>("GET", "state");
      setState(s); setLocked(false); setOffline(false);
      if (!s.girls.some(g => g.slug === current.current)) setSlug(s.girls[0]?.slug ?? "");
    } catch (e) {
      if ((e as ApiError).status === 401) setLocked(true);
      else setOffline(true);
    }
  }, []);
  const loadGirl = useCallback(async () => {
    const at = current.current;
    if (!at) return setGirl(undefined);
    try {
      const g = await api<Girl>("GET", `girls/${encodeURIComponent(at)}`);
      if (current.current === at) setGirl(g);
    } catch (e) {
      if ((e as ApiError).status === 404) void loadState();
    }
  }, [loadState]);

  useEffect(() => { void loadState(); }, [loadState]);
  useEffect(() => {
    if (slug) history.replaceState(null, "", `#${encodeURIComponent(slug)}`);
    setTyping(false);
    void loadGirl();
  }, [slug, loadGirl]);
  useEffect(() => { const t = setInterval(() => tick(n => n + 1), 20_000); return () => clearInterval(t); }, []);

  useEffect(() => {
    if (locked) return;
    const es = new EventSource("/api/events");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => { clearTimeout(timer); timer = setTimeout(() => { void loadGirl(); void loadState(); }, 180); };
    es.onopen = () => { setOffline(false); soon(); };
    es.onerror = () => setOffline(true);
    es.onmessage = e => {
      const { slug: who, type, data } = JSON.parse(e.data);
      if (who === current.current && type === "typing") return setTyping(data);
      if (who === current.current && type === "message") {
        if ((data as Message).who === "her") setTyping(false);
        setGirl(g => g && g.slug === who && !g.messages.some(m => m.id === data.id) ? { ...g, messages: [...g.messages, data] } : g);
      }
      soon();
    };
    return () => { es.close(); clearTimeout(timer); };
  }, [locked, loadGirl, loadState]);

  const act = async (path: string, body?: unknown) => {
    const g = await api<Girl>("POST", `girls/${encodeURIComponent(slug)}/${path}`, body ?? {});
    setGirl(g);
  };

  if (locked) return <Lock onOpen={loadState} />;
  if (!state) return <div className="boot">{offline ? <><h1>Нет связи с программой</h1><p>Запусти girl-agent ещё раз, страница оживёт сама.</p></> : null}</div>;
  if (creating || !state.girls.length) {
    return <Onboarding state={state} onClose={state.girls.length ? () => setCreating(false) : undefined}
      onDone={g => { setCreating(false); setGirl(g); setSlug(g.slug); setTab("chat"); void loadState(); }} />;
  }
  if (!girl || girl.slug !== slug) return <div className="boot" />;

  const s = girl.status, tz = girl.config.tz, now = Date.now(), hour = hourOf(now, tz);
  const month = new Date(now).getMonth(), date = new Date(now).getDate();
  const out = /на (парах|работе|смене|учёбе|паре)|в (институте|универе|студии|колледже|офисе|кофейне|зале|спортзале|магазине|метро)|гуля|вышла|дорог|поехала|едет|at uni|shift/i.test(s.doing);
  return (
    <div className="app" data-dark={isDark(hour)} data-tab={tab}>
      <aside className="her">
        <header className="stage-view">
          <Scene slug={girl.slug} hour={hour} asleep={s.asleep || !girl.running} home={!out} online={s.online && girl.running} winter={(month === 11 && date > 14) || month < 2} />
          <nav className="people" aria-label="Девушки">
            {state.girls.map(g => (
              <button key={g.slug} className={g.slug === slug ? "on" : ""} onClick={() => setSlug(g.slug)} title={`${g.name}: ${g.running ? g.doing : "выключена"}`}>
                {g.name}{g.problem ? <i className="bad" /> : g.online && g.running ? <i /> : null}
              </button>
            ))}
            <button className="add" onClick={() => setCreating(true)} aria-label="Познакомиться с новой">+</button>
          </nav>
          <div className="title">
            <h1>{girl.name}</h1>
            <p>{!girl.running ? "Выключена" : s.paused ? "На паузе" : `${s.doing[0].toUpperCase()}${s.doing.slice(1)}`}<span>у неё {time(now, tz)}</span></p>
          </div>
        </header>
        <Panel girl={girl} state={state} tab={tab} setTab={setTab} act={act} reload={loadGirl} onTelegram={() => setTelegram(true)}
          onRemoved={() => { setGirl(undefined); void loadState(); }} />
      </aside>
      <Chat girl={girl} typing={typing} offline={offline} act={act} onTelegram={() => setTelegram(true)} />
      {telegram && <Telegram girl={girl} state={state} onClose={() => setTelegram(false)} onChange={g => { if (g) setGirl(g); void loadGirl(); }} />}
    </div>
  );
}

function Lock({ onOpen }: { onOpen: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const enter = async (e: FormEvent) => {
    e.preventDefault();
    try { await api("POST", "login", { password }); onOpen(); } catch (err) { setError((err as Error).message); }
  };
  return (
    <form className="boot lock" onSubmit={enter}>
      <h1>Кто там?</h1>
      <p>Пароль напечатан там, где запущен girl-agent. Ещё он лежит в файле <code>webui-password</code> в папке с данными.</p>
      <input type="password" autoFocus autoComplete="current-password" aria-label="Пароль" value={password} onChange={e => setPassword(e.target.value)} />
      {error && <p className="error" role="alert">{error}</p>}
      <button className="go" disabled={!password}>Войти</button>
    </form>
  );
}
