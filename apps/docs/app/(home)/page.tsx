import Link from "next/link";
import {
  ArrowRight,
  Bot,
  Code2,
  HeartHandshake,
  MessagesSquare,
  Moon,
  Sparkles,
} from "lucide-react";

export default function HomePage() {
  return (
    <main className="container mx-auto flex flex-col gap-16 px-4 py-16">
      <section className="flex flex-col items-center gap-6 text-center">
        <span className="rounded-full border border-fd-border bg-fd-secondary/40 px-4 py-1 text-xs font-medium text-fd-muted-foreground">
          docs · girl-agent
        </span>
        <h1 className="text-4xl font-bold tracking-tight md:text-6xl">
          ИИ-девушка,
          <br />
          у&nbsp;которой есть своя жизнь
        </h1>
        <p className="max-w-2xl text-lg text-fd-muted-foreground">
          У неё свой день, сон, настроение и память. Она бывает занята, обижается и пишет первой.
          Разговаривать можно прямо в браузере, Telegram по желанию.
        </p>
        <div className="mt-2 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/docs/users/quick-start"
            className="inline-flex items-center gap-2 rounded-md bg-fd-primary px-5 py-2.5 text-sm font-medium text-fd-primary-foreground transition hover:opacity-90"
          >
            Быстрый старт <ArrowRight className="h-4 w-4" />
          </Link>
          <Link
            href="/docs/developers"
            className="inline-flex items-center gap-2 rounded-md border border-fd-border bg-fd-secondary px-5 py-2.5 text-sm font-medium transition hover:bg-fd-secondary/80"
          >
            Разработчикам <Code2 className="h-4 w-4" />
          </Link>
        </div>
      </section>

      <section className="grid gap-6 md:grid-cols-2">
        <TrackCard
          href="/docs/users"
          accent="from-pink-500/15 via-pink-500/5"
          icon={<Sparkles className="h-7 w-7" />}
          title="Пользоваться"
          subtitle="без кода"
          description="От первого разговора до сервера, который работает круглые сутки."
          bullets={[
            "Запуск через npm или Docker",
            "Telegram: бот или обычный аккаунт",
            "Провайдеры и локальные модели",
            "Характер, сон, расписание",
            "Что делать, если сломалось",
          ]}
        />
        <TrackCard
          href="/docs/developers"
          accent="from-violet-500/15 via-violet-500/5"
          icon={<Code2 className="h-7 w-7" />}
          title="Разработчикам"
          subtitle="под капотом"
          description="Как устроен ход, как она живёт свой день и как помочь проекту."
          bullets={["Цикл хода", "Движок жизни", "Теги ответа", "Headless-протокол"]}
        />
      </section>

      <section className="grid gap-4 md:grid-cols-3">
        <Feature icon={<Moon />} title="Свой день" desc="Подъём, занятия, сон. Телефон она берёт, когда ей удобно." />
        <Feature icon={<HeartHandshake />} title="Отношения" desc="9 стадий, пять чувств и обиды, которые не проходят по кнопке." />
        <Feature icon={<MessagesSquare />} title="Память" desc="Помнит важное и ведёт дневник. Всё можно посмотреть, поправить и удалить." />
        <Feature icon={<Bot />} title="Один запрос на ответ" desc="Claude, GPT, Gemini и другие или локальная модель." />
      </section>

      <section className="rounded-2xl border border-fd-border bg-fd-secondary/30 p-8">
        <h2 className="text-2xl font-semibold">Запуск</h2>
        <p className="mt-2 text-fd-muted-foreground">Нужен Node.js 22.13 или новее.</p>
        <pre className="mt-4 overflow-x-auto rounded-md border border-fd-border bg-fd-card p-4 text-sm">
          <code>{`npm install -g https://github.com/AnnenkovLabs/girl-agent/releases/latest/download/girl-agent.tgz\ngirl-agent`}</code>
        </pre>
        <p className="mt-4 text-sm text-fd-muted-foreground">
          Интерфейс откроется на{" "}
          <code className="rounded bg-fd-secondary px-1 py-0.5">http://localhost:3000</code>.
        </p>
      </section>
    </main>
  );
}

function Feature({ icon, title, desc }: { icon: React.ReactNode; title: string; desc: string }) {
  return (
    <div className="rounded-xl border border-fd-border bg-fd-card p-5">
      <div className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-md bg-fd-primary/10 text-fd-primary">
        {icon}
      </div>
      <h3 className="text-base font-semibold">{title}</h3>
      <p className="mt-1 text-sm text-fd-muted-foreground">{desc}</p>
    </div>
  );
}

function TrackCard({
  href,
  accent,
  icon,
  title,
  subtitle,
  description,
  bullets,
}: {
  href: string;
  accent: string;
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  description: string;
  bullets: string[];
}) {
  return (
    <Link
      href={href}
      className={`group relative overflow-hidden rounded-2xl border border-fd-border bg-gradient-to-br ${accent} to-transparent p-6 transition hover:border-fd-primary/40`}
    >
      <div className="mb-4 inline-flex h-12 w-12 items-center justify-center rounded-lg bg-fd-card text-fd-primary">
        {icon}
      </div>
      <div className="mb-1 text-xs uppercase tracking-wider text-fd-muted-foreground">{subtitle}</div>
      <h2 className="text-2xl font-bold">{title}</h2>
      <p className="mt-2 text-sm text-fd-muted-foreground">{description}</p>
      <ul className="mt-4 space-y-1 text-sm">
        {bullets.map((b) => (
          <li key={b} className="flex gap-2">
            <span className="text-fd-primary">·</span>
            <span>{b}</span>
          </li>
        ))}
      </ul>
      <span className="mt-5 inline-flex items-center gap-1 text-sm font-medium text-fd-primary group-hover:gap-2 transition-all">
        Открыть <ArrowRight className="h-4 w-4" />
      </span>
    </Link>
  );
}
