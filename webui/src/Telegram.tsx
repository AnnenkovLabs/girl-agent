import { useEffect, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { api, type Girl, type State } from "./api";

type Step = { step: "qr"; url: string } | { step: "code"; via: string } | { step: "password"; hint?: string } | { step: "done"; girl: Girl };

/** Подключение к Telegram. Каждый экран отвечает на вопрос «что мне сейчас нажать». */
export function Telegram({ girl, state, onClose, onChange }: { girl: Girl; state: State; onClose: () => void; onChange: (g?: Girl) => void }) {
  const linked = girl.config.mode !== "web";
  const [way, setWay] = useState<"" | "bot" | "account">("");
  const [done, setDone] = useState(false);
  const [token, setToken] = useState("");
  const [keys, setKeys] = useState({ apiId: "", apiHash: "" });
  const [haveKeys, setHaveKeys] = useState(state.appKeys || girl.config.telegram.hasApi);
  const [byPhone, setByPhone] = useState(false);
  const [phone, setPhone] = useState("");
  const [secret, setSecret] = useState("");
  const [step, setStep] = useState<Step>();
  const [proxy, setProxy] = useState(girl.config.telegram.proxy);
  const [apiRoot, setApiRoot] = useState(girl.config.telegram.botApi?.apiRoot ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [round, setRound] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const url = `girls/${encodeURIComponent(girl.slug)}/telegram`;
  const extra = { ...(proxy.includes("•") ? {} : { proxy }), apiRoot, ...(keys.apiId ? keys : {}) };

  useEffect(() => { dialog.current?.showModal(); return () => { void api("POST", `${url}/cancel`).catch(() => {}); }; }, []);

  const go = async (name: string, body: object = {}) => {
    setBusy(true); setError("");
    try {
      const r = await api<Step>("POST", `${url}/${name}`, { ...extra, ...body });
      setSecret("");
      if (r.step === "done") { onChange(r.girl); setDone(true); } else setStep(r);
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };

  // пока на экране QR, спрашиваем, не отсканировали ли его
  const scanning = way === "account" && haveKeys && !byPhone && !done && step?.step !== "password";
  useEffect(() => {
    if (!scanning) return;
    let stop = false, fresh = true;
    void (async () => {
      while (!stop) {
        try {
          const r = await api<Step>("POST", `${url}/qr`, { ...extra, fresh });
          fresh = false;
          if (stop) return;
          setError("");
          if (r.step === "done") { onChange(r.girl); setDone(true); return; }
          setStep(r);
          if (r.step === "password") return;
        } catch (e) { if (!stop) setError((e as Error).message); return; }
        await new Promise(r => setTimeout(r, 2000));
      }
    })();
    return () => { stop = true; };
  }, [scanning, round]);

  const again = () => { setError(""); setStep(undefined); setRound(n => n + 1); };

  const s = girl.status, tg = s.telegram;
  const wrote = !!tg?.owner && girl.messages.some(m => m.who === "him");
  const link = s.self?.username ? `https://t.me/${s.self.username}${tg?.code ? `?text=${tg.code}` : ""}` : undefined;
  return (
    <dialog ref={dialog} className="modal" onClose={onClose} onClick={e => { if (e.target === dialog.current) dialog.current?.close(); }}>
      <button className="close" aria-label="Закрыть" onClick={() => dialog.current?.close()}>×</button>
      {done || (linked && !way) ? (
        <>
          <h2>{wrote ? "Всё, она на связи" : girl.running ? "Осталось написать ей" : "Telegram подключён"}</h2>
          {s.problem && <p className="error" role="alert">{s.problem}</p>}
          <ol className="steps">
            <li className="ok">{s.self?.username ? `@${s.self.username} подключён` : "Аккаунт подключён"}</li>
            {tg?.code && <li>Со своего аккаунта пришли ей код <b className="code">{tg.code}</b>. Так она поймёт, что её человек это ты, а не случайный знакомый.</li>}
            <li className={wrote ? "ok" : ""}>{wrote ? "Твоё сообщение дошло" : "Жду твоё первое сообщение. Напиши что угодно, эта строчка сразу изменится"}</li>
          </ol>
          <div className="actions">
            {link && !wrote && <a className="go" href={link} target="_blank" rel="noreferrer">Открыть чат с ней</a>}
            {wrote && <button className="go" onClick={() => dialog.current?.close()}>Отлично</button>}
            <button onClick={() => { setDone(false); setWay(girl.config.mode === "bot" ? "bot" : "account"); }}>Переподключить</button>
            <button onClick={() => void go("off").then(() => dialog.current?.close())}>Вернуть в браузер</button>
          </div>
        </>
      ) : !way ? (
        <>
          <h2>Где {girl.name} будет писать?</h2>
          <div className="ways">
            <button onClick={() => setWay("bot")}><b>Бот</b><span>Готово за минуту, ничего регистрировать не нужно. Но в чате будет пометка «бот», и нет статуса «в сети».</span></button>
            <button onClick={() => setWay("account")}><b>Живой аккаунт</b><span>Неотличимо от человека: «в сети», прочитано, реакции. Нужен отдельный номер, свой основной лучше не отдавать.</span></button>
          </div>
        </>
      ) : way === "bot" ? (
        <form onSubmit={e => { e.preventDefault(); void go("bot", { token }); }}>
          <h2>Создай бота</h2>
          <ol className="steps">
            <li>Открой <a href="https://t.me/BotFather?text=/newbot" target="_blank" rel="noreferrer">@BotFather</a> и отправь <code>/newbot</code></li>
            <li>Придумай имя, например «{girl.name}», и адрес, который кончается на <code>bot</code></li>
            <li>Скопируй сюда его ответ, можно целиком: токен найдётся сам</li>
          </ol>
          <label className="field"><span>Токен</span><textarea rows={2} autoFocus value={token} onChange={e => setToken(e.target.value)} placeholder="123456789:AAF..." spellCheck={false} /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="go big" disabled={busy || !token.trim()}>{busy ? <span className="dots">Подключаю</span> : "Подключить"}</button>
          <Blocked proxy={proxy} setProxy={setProxy} apiRoot={apiRoot} setApiRoot={setApiRoot} open={/связи/.test(error)} />
        </form>
      ) : !haveKeys ? (
        <form onSubmit={e => { e.preventDefault(); setHaveKeys(true); }}>
          <h2>Ключи Telegram</h2>
          <ol className="steps">
            <li>Зайди на <a href="https://my.telegram.org/apps" target="_blank" rel="noreferrer">my.telegram.org</a>. Код придёт в приложение Telegram, а не по SMS</li>
            <li>Заполни App title и Short name любыми словами, Platform поставь Desktop</li>
            <li>Скопируй <code>api_id</code> и <code>api_hash</code></li>
          </ol>
          <details><summary>Сайт не открывается или пишет ERROR</summary><p>Он не любит VPN и блокировщики рекламы. Попробуй без них, в приватном окне или с мобильного интернета. Если без VPN не открывается совсем, выбери в нём страну своего номера.</p></details>
          <div className="line">
            <label className="field"><span>api_id</span><input inputMode="numeric" autoFocus value={keys.apiId} onChange={e => setKeys({ ...keys, apiId: e.target.value.replace(/\D/g, "") })} /></label>
            <label className="field wide"><span>api_hash</span><input value={keys.apiHash} spellCheck={false} onChange={e => setKeys({ ...keys, apiHash: e.target.value.trim() })} /></label>
          </div>
          <button className="go big" disabled={!keys.apiId || !/^[a-f0-9]{32}$/i.test(keys.apiHash)}>Дальше</button>
          <p className="note">Не хочется возиться? <button type="button" className="quiet" onClick={() => setWay("bot")}>Подключи бота</button>, ему это не нужно.</p>
        </form>
      ) : step?.step === "password" ? (
        <form onSubmit={e => { e.preventDefault(); void go("password", { password: secret }); }}>
          <h2>Облачный пароль</h2>
          <p>На аккаунте включена двухэтапная защита.{step.hint ? ` Подсказка: ${step.hint}` : ""}</p>
          <label className="field"><span>Пароль</span><input type="password" autoFocus value={secret} onChange={e => setSecret(e.target.value)} /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="go big" disabled={busy || !secret}>{busy ? <span className="dots">Вхожу</span> : "Войти"}</button>
        </form>
      ) : byPhone ? (
        step?.step === "code" ? (
          <form onSubmit={e => { e.preventDefault(); void go("code", { code: secret }); }}>
            <h2>Код из Telegram</h2>
            <p>{step.via === "app" ? "Он пришёл не по SMS, а в приложение: открой Telegram на этом номере, там чат «Telegram» с цифрами." : "Он придёт по SMS на этот номер."}</p>
            <label className="field"><span>Код</span><input inputMode="numeric" autoComplete="one-time-code" autoFocus value={secret} onChange={e => setSecret(e.target.value)} /></label>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="go big" disabled={busy || secret.replace(/\D/g, "").length < 5}>{busy ? <span className="dots">Проверяю</span> : "Войти"}</button>
            <p className="note">Код так и не пришёл? <button type="button" className="quiet" onClick={() => { setStep(undefined); setError(""); setByPhone(false); }}>Войди по QR</button>, там код не нужен.</p>
          </form>
        ) : (
          <form onSubmit={e => { e.preventDefault(); void go("phone", { phone, fresh: true }); }}>
            <h2>Номер её аккаунта</h2>
            <label className="field"><span>Номер</span><input type="tel" autoFocus value={phone} placeholder="+7 900 000 00 00" onChange={e => setPhone(e.target.value)} /></label>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="go big" disabled={busy || phone.replace(/\D/g, "").length < 9}>{busy ? <span className="dots">Отправляю</span> : "Получить код"}</button>
            <p className="note"><button type="button" className="quiet" onClick={() => { setError(""); setStep(undefined); setByPhone(false); }}>Вернуться к QR</button></p>
            <Blocked proxy={proxy} setProxy={setProxy} open={/связи/.test(error)} />
          </form>
        )
      ) : (
        <>
          <h2>Отсканируй с её телефона</h2>
          <div className={error ? "" : "qr"}>
            {step?.step === "qr" ? <Qr text={step.url} /> : !error && <div className="qr-wait"><span className="dots">Связываюсь с Telegram</span></div>}
            <ol className="steps"><li>Открой Telegram на её номере</li><li>Настройки, Устройства, Подключить устройство</li><li>Наведи камеру. Код из SMS не понадобится</li></ol>
          </div>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="actions">
            {error && <button onClick={again}>Попробовать ещё раз</button>}
            {error && !state.appKeys && <button onClick={() => { setError(""); setHaveKeys(false); }}>Исправить ключи</button>}
            <button onClick={() => { setError(""); setStep(undefined); setByPhone(true); }}>Войти по номеру</button>
          </div>
          <Blocked proxy={proxy} setProxy={setProxy} onApply={again} open={/связи/.test(error)} />
        </>
      )}
      {way && !done && <button className="quiet back" onClick={() => { setWay(""); setStep(undefined); setError(""); setByPhone(false); }}>Другой способ</button>}
    </dialog>
  );
}

function Blocked({ proxy, setProxy, apiRoot, setApiRoot, onApply, open }: { proxy: string; setProxy: (v: string) => void; apiRoot?: string; setApiRoot?: (v: string) => void; onApply?: () => void; open: boolean }) {
  return (
    <details open={open}><summary>Telegram у меня заблокирован</summary>
      <p>Если на компьютере включён VPN, girl-agent сама попробует пойти через него. Не вышло, тогда укажи прокси.</p>
      <label className="field"><span>Прокси</span><input value={proxy} spellCheck={false} placeholder={setApiRoot ? "socks5://логин:пароль@адрес:порт" : "tg://proxy?... или socks5://адрес:порт"} onChange={e => setProxy(e.target.value.trim())} /></label>
      {onApply && proxy && <div className="actions"><button type="button" onClick={onApply}>Подключиться через него</button></div>}
      {setApiRoot && <label className="field"><span>Свой адрес Bot API</span><input value={apiRoot} spellCheck={false} placeholder="https://api.telegram.org" onChange={e => setApiRoot(e.target.value.trim())} /></label>}
    </details>
  );
}

function Qr({ text }: { text: string }) {
  const q = qrcode(0, "M");
  q.addData(text); q.make();
  const n = q.getModuleCount();
  let d = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  return <svg className="qr-code" viewBox={`-2 -2 ${n + 4} ${n + 4}`} role="img" aria-label="QR-код для входа"><rect x="-2" y="-2" width={n + 4} height={n + 4} fill="#fff" /><path d={d} fill="#0C0A06" /></svg>;
}
