import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, dayOf, time, type Girl, type Message } from "./api";

const REACTIONS = ["❤", "😁", "🔥", "👍", "😢", "🤯"];

export function Chat({ girl, typing, offline, act, onTelegram }: {
  girl: Girl; typing: boolean; offline: boolean; act: (path: string, body?: unknown) => Promise<void>; onTelegram: () => void;
}) {
  const { status: s, config } = girl;
  const [draft, setDraft] = useState(() => localStorage.getItem(`draft:${girl.slug}`) ?? "");
  const [older, setOlder] = useState<Message[]>([]);
  const [end, setEnd] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [image, setImage] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);

  useEffect(() => { setDraft(localStorage.getItem(`draft:${girl.slug}`) ?? ""); setOlder([]); setEnd(false); stick.current = true; box.current?.focus(); }, [girl.slug]);
  useEffect(() => { localStorage.setItem(`draft:${girl.slug}`, draft); }, [draft, girl.slug]);
  const messages = [...older.filter(o => !girl.messages.some(m => m.id === o.id)), ...girl.messages];
  const last = messages.at(-1);
  useLayoutEffect(() => { if (stick.current && list.current) list.current.scrollTop = list.current.scrollHeight; }, [last?.id, typing, girl.slug]);
  useLayoutEffect(() => { const b = box.current; if (b) { b.style.height = "0"; b.style.height = `${Math.min(b.scrollHeight, 180)}px`; } }, [draft]);

  const more = async () => {
    const el = list.current!, before = el.scrollHeight;
    const r = await api<{ messages: Message[] }>("GET", `girls/${encodeURIComponent(girl.slug)}/messages?before=${messages[0].id}`);
    if (r.messages.length < 60) setEnd(true);
    setOlder(o => [...r.messages, ...o]);
    requestAnimationFrame(() => { el.scrollTop += el.scrollHeight - before; });
  };
  const send = async () => {
    const text = draft.trim();
    if ((!text && !image) || busy) return;
    setBusy(true); setError(""); stick.current = true;
    setDraft(""); setImage(undefined);
    try {
      await api("POST", `girls/${encodeURIComponent(girl.slug)}/say`, { text, image });
    } catch (e) {
      setDraft(d => d || text); setImage(image);
      setError((e as Error).message);
    } finally { setBusy(false); }
  };
  const attach = async (file?: File) => {
    if (!file?.type.startsWith("image/")) return;
    const bmp = await createImageBitmap(file).catch(() => undefined);
    if (!bmp) return setError("Не получилось открыть картинку.");
    const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = bmp.width * k; c.height = bmp.height * k;
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    setImage(c.toDataURL("image/jpeg", 0.85));
    box.current?.focus();
  };

  const lastSeen = messages.findLast(m => m.who === "him" && m.seen)?.id;
  const inTg = config.mode !== "web";
  const waiting = s.unseen > 0 && !typing;
  return (
    <main className="chat" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (!inTg) void attach(e.dataTransfer.files[0]); }}>
      <div className="log" ref={list} role="log" aria-live="polite" onScroll={e => { const t = e.currentTarget; stick.current = t.scrollHeight - t.scrollTop - t.clientHeight < 80; }}>
        {messages.length >= 60 && !end && <button className="quiet center" onClick={() => void more()}>Показать раньше</button>}
        {!messages.length && (
          <div className="first">
            <h2>{inTg ? "Напиши ей в Telegram" : "Напиши ей первым"}</h2>
            <p>{inTg ? "Как только сообщение дойдёт, оно появится здесь." : "Она про тебя пока почти ничего не знает. Всё, что расскажешь, запомнит."}</p>
          </div>
        )}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const newDay = !prev || dayOf(prev.at) !== dayOf(m.at);
          const joined = prev && !newDay && prev.who === m.who && m.at - prev.at < 180_000;
          return (
            <div key={m.id} className={`row ${m.who}${joined ? " joined" : ""}`}>
              {newDay && <span className="date">{dayOf(m.at)}</span>}
              {m.who === "event" ? <span className="event">{m.text}</span> : (
                <div className="bubble">
                  {m.media?.file && <img src={`/api/girls/${encodeURIComponent(girl.slug)}/media/${m.media.file}`} alt="Картинка" loading="lazy" />}
                  {m.media && !m.media.file && <em>{m.media.emoji ?? { voice: "голосовое", video: "видео", video_note: "кружок", document: "файл" }[m.media.kind] ?? "вложение"}</em>}
                  {m.text}
                  <time>{time(m.at)}</time>
                  {m.reaction && <b className="reaction">{m.reaction}</b>}
                  {m.who === "her" && !inTg && (
                    <span className="react">{REACTIONS.map(r => <button key={r} aria-label={`Реакция ${r}`} onClick={() => void api("POST", `girls/${encodeURIComponent(girl.slug)}/react`, { id: m.id, emoji: m.reaction === r ? null : r })}>{r}</button>)}</span>
                  )}
                </div>
              )}
              {m.id === lastSeen && last?.id === m.id && <span className="seen">прочитано</span>}
            </div>
          );
        })}
        {typing && <div className="row her"><div className="bubble typing" aria-label="печатает"><i /><i /><i /></div></div>}
      </div>

      {(waiting || s.problem || !girl.running || offline || s.paused) && (
        <div className={`why${s.problem || offline ? " bad" : ""}`} role="status">
          <span>{offline ? "Связь с программой пропала, жду, когда вернётся." : s.why}</span>
          {!offline && !girl.running ? <button onClick={() => void act("start").catch(e => setError(e.message))}>Включить</button>
            : s.paused ? <button onClick={() => void act("resume")}>Продолжить</button>
              : waiting && !s.problem && (s.lookAt ?? 0) - Date.now() > 20_000 ? <button onClick={() => void act("wake")}>{s.asleep ? "Разбудить" : "Позвать"}</button> : null}
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {inTg ? (
        <div className="compose tg">
          <span>{s.telegram?.owner ? `Вы переписываетесь в Telegram${s.self?.username ? ` (@${s.self.username})` : ""}` : "Она ждёт твоего первого сообщения в Telegram"}</span>
          {s.self?.username ? <a className="go" href={`https://t.me/${s.self.username}`} target="_blank" rel="noreferrer">Открыть чат</a> : <button className="go" onClick={onTelegram}>Подключение</button>}
        </div>
      ) : (
        <form className="compose" onSubmit={e => { e.preventDefault(); void send(); }}>
          {image && <div className="attached"><img src={image} alt="Прикреплённая картинка" /><button type="button" onClick={() => setImage(undefined)} aria-label="Убрать картинку">×</button></div>}
          <label className="clip" title="Картинка"><input type="file" accept="image/*" onChange={e => { void attach(e.target.files?.[0]); e.target.value = ""; }} />
            <svg viewBox="0 0 24 24" aria-hidden><path d="M20 11.5 12 19.4a5 5 0 0 1-7-7l8.400-8.300a3.300 3.300 0 0 1 4.700 4.700l-8.400 8.200a1.600 1.600 0 0 1-2.300-2.300l7.700-7.500" /></svg><span className="sr">Прикрепить картинку</span></label>
          <textarea ref={box} rows={1} value={draft} autoFocus placeholder="Сообщение" aria-label="Сообщение" onChange={e => setDraft(e.target.value)}
            onPaste={e => { const f = [...e.clipboardData.files][0]; if (f) { e.preventDefault(); void attach(f); } }}
            onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !matchMedia("(pointer: coarse)").matches) { e.preventDefault(); void send(); } }} />
          <button className="send" disabled={(!draft.trim() && !image) || busy || offline} aria-label="Отправить"><svg viewBox="0 0 24 24" aria-hidden><path d="M12 20V5m-6.500 6L12 4.500 18.500 11" /></svg></button>
        </form>
      )}
    </main>
  );
}
