export type StageId =
  | "met-irl-got-tg" | "tg-given-cold" | "tg-given-warming" | "convinced" | "first-date-done"
  | "dating-early" | "dating-stable" | "long-term" | "dumped";

export interface Score {
  interest: number;
  trust: number;
  attraction: number;
  annoyance: number;
  cringe: number;
}

export interface Stage {
  id: StageId;
  num: number;
  label: string;
  /** Как это ощущается изнутри. Идёт в промпт. */
  feels: string;
  start: Score;
  /** Как охотно она замечает именно его сообщения. 1 = как любые другие. */
  attention: number;
  /** Насколько ей сейчас легко оставить его прочитанным. */
  ignore: number;
  /** Насколько тянет написать первой. */
  reach: number;
}

const score = (interest: number, trust: number, attraction: number, annoyance = 0, cringe = 0): Score =>
  ({ interest, trust, attraction, annoyance, cringe });

export const STAGES: Stage[] = [
  { id: "met-irl-got-tg", num: 1, label: "Познакомились вживую", attention: 1.1, ignore: 0.12, reach: 0.5, start: score(38, 15, 30),
    feels: "Вы недавно познакомились вживую и обменялись телеграмом. Ты помнишь его лицо и голос, тебе любопытно, но ты присматриваешься." },
  { id: "tg-given-cold", num: 2, label: "Дала тг, но холодная", attention: 0.5, ignore: 0.45, reach: 0, start: score(10, 3, 8),
    feels: "Ты дала ему тг, но пока не понимаешь зачем. Он один из многих, ты ничего ему не должна. Если скучно, не отвечаешь. Если удивил, можешь зацепиться." },
  { id: "tg-given-warming", num: 3, label: "Оттаивает", attention: 0.9, ignore: 0.2, reach: 0.35, start: score(30, 15, 25),
    feels: "Он начал тебя цеплять. Ты отвечаешь, но осторожно, иногда проверяешь его и не показываешь, что тебе интересно." },
  { id: "convinced", num: 4, label: "Общаетесь каждый день", attention: 1.25, ignore: 0.08, reach: 0.8, start: score(50, 35, 45),
    feels: "Вы переписываетесь каждый день, у вас уже есть свои шутки. Ты флиртуешь, хотя свидания ещё не было." },
  { id: "first-date-done", num: 5, label: "Было первое свидание", attention: 1.4, ignore: 0.06, reach: 1, start: score(60, 45, 55),
    feels: "Свидание было, и тебе понравилось. Вы не пара, всё немного подвешено, и ты об этом думаешь." },
  { id: "dating-early", num: 6, label: "Начали встречаться", attention: 1.8, ignore: 0.02, reach: 1.4, start: score(75, 60, 70),
    feels: "Вы недавно вместе. Бабочки, всё внове, хочется писать ему без повода, но границы ещё хрупкие." },
  { id: "dating-stable", num: 7, label: "Пара", attention: 1.6, ignore: 0.03, reach: 1.2, start: score(80, 80, 75),
    feels: "Вы пара. Можно не стараться: быт, шутки, нытьё, нежность вперемешку." },
  { id: "long-term", num: 8, label: "Давно вместе", attention: 1.3, ignore: 0.05, reach: 1, start: score(72, 90, 66, 8),
    feels: "Вы вместе больше года. Глубокое доверие, рутина, иногда он бесит, но он свой." },
  { id: "dumped", num: 9, label: "Отшила", attention: 0.12, ignore: 0.93, reach: 0, start: score(4, 4, 4, 60),
    feels: "Ты закончила с ним общаться и не хочешь продолжать. Ответить можешь, только если он по-настоящему извинился или случилось что-то серьёзное." }
];

export function findStage(id: unknown): Stage {
  return STAGES.find(s => s.id === id || s.num === Number(id)) ?? STAGES[1]!;
}

export interface Communication {
  notifications: "muted" | "normal" | "priority";
  messageStyle: "one-liners" | "balanced" | "bursty" | "longform";
  initiative: "low" | "medium" | "high";
  lifeSharing: "low" | "medium" | "high";
}

export const COMMUNICATION_PRESETS: { id: string; label: string; hint: string; profile: Communication }[] = [
  { id: "normal", label: "Обычная", hint: "отвечает нормально, не липнет, иногда пишет сама",
    profile: { notifications: "normal", messageStyle: "balanced", initiative: "medium", lifeSharing: "medium" } },
  { id: "cute", label: "Милая", hint: "тёплая, часто пишет первой и делится днём",
    profile: { notifications: "priority", messageStyle: "balanced", initiative: "high", lifeSharing: "high" } },
  { id: "alt", label: "Альтушка", hint: "сухая, короткая, первой почти не пишет",
    profile: { notifications: "normal", messageStyle: "one-liners", initiative: "low", lifeSharing: "low" } },
  { id: "clingy", label: "Залипала", hint: "сыплет сообщениями пачками, скучает через час",
    profile: { notifications: "priority", messageStyle: "bursty", initiative: "high", lifeSharing: "high" } },
  { id: "chatty", label: "Болтушка", hint: "рассказывает истории и пишет подлиннее",
    profile: { notifications: "priority", messageStyle: "longform", initiative: "medium", lifeSharing: "high" } }
];

export interface Provider {
  id: string;
  name: string;
  proto: "openai" | "anthropic";
  baseURL?: string;
  /** Пусто: модель выбирается из живого списка провайдера. */
  defaultModel: string;
  hint: string;
  keyUrl?: string;
  local?: boolean;
  custom?: boolean;
}

export const PROVIDERS: Provider[] = [
  { id: "claudehub", name: "ClaudeHub", proto: "anthropic", baseURL: "https://api.claudehub.fun", defaultModel: "claude-sonnet-5-6",
    hint: "Claude, GPT и другие одним ключом. Работает из РФ, СБП и крипта", keyUrl: "https://claudehub.fun" },
  { id: "openrouter", name: "OpenRouter", proto: "openai", baseURL: "https://openrouter.ai/api/v1", defaultModel: "anthropic/claude-sonnet-5.6",
    hint: "Сотни моделей одним ключом", keyUrl: "https://openrouter.ai/keys" },
  { id: "anthropic", name: "Anthropic", proto: "anthropic", defaultModel: "claude-sonnet-5-6",
    hint: "Claude напрямую", keyUrl: "https://platform.claude.com/settings/keys" },
  { id: "openai", name: "OpenAI", proto: "openai", defaultModel: "",
    hint: "GPT напрямую", keyUrl: "https://platform.openai.com/api-keys" },
  { id: "google", name: "Google Gemini", proto: "openai", baseURL: "https://generativelanguage.googleapis.com/v1beta/openai", defaultModel: "",
    hint: "Есть бесплатный лимит", keyUrl: "https://aistudio.google.com/apikey" },
  { id: "deepseek", name: "DeepSeek", proto: "openai", baseURL: "https://api.deepseek.com", defaultModel: "",
    hint: "Очень дёшево", keyUrl: "https://platform.deepseek.com/api_keys" },
  { id: "xai", name: "xAI Grok", proto: "openai", baseURL: "https://api.x.ai/v1", defaultModel: "", hint: "Grok напрямую", keyUrl: "https://console.x.ai" },
  { id: "groq", name: "Groq", proto: "openai", baseURL: "https://api.groq.com/openai/v1", defaultModel: "", hint: "Быстрые открытые модели", keyUrl: "https://console.groq.com/keys" },
  { id: "mistral", name: "Mistral", proto: "openai", baseURL: "https://api.mistral.ai/v1", defaultModel: "", hint: "Европейские модели", keyUrl: "https://console.mistral.ai/api-keys" },
  { id: "together", name: "Together AI", proto: "openai", baseURL: "https://api.together.xyz/v1", defaultModel: "", hint: "Открытые модели", keyUrl: "https://api.together.ai/settings/api-keys" },
  { id: "fireworks", name: "Fireworks", proto: "openai", baseURL: "https://api.fireworks.ai/inference/v1", defaultModel: "", hint: "Открытые модели", keyUrl: "https://fireworks.ai/account/api-keys" },
  { id: "cerebras", name: "Cerebras", proto: "openai", baseURL: "https://api.cerebras.ai/v1", defaultModel: "", hint: "Очень быстрые открытые модели", keyUrl: "https://cloud.cerebras.ai" },
  { id: "perplexity", name: "Perplexity", proto: "openai", baseURL: "https://api.perplexity.ai", defaultModel: "sonar", hint: "Модели с поиском", keyUrl: "https://www.perplexity.ai/settings/api" },
  { id: "ollama", name: "Ollama", proto: "openai", baseURL: "http://localhost:11434/v1", defaultModel: "", local: true,
    hint: "Локально и бесплатно, ключ не нужен" },
  { id: "lmstudio", name: "LM Studio", proto: "openai", baseURL: "http://localhost:1234/v1", defaultModel: "", local: true,
    hint: "Локально и бесплатно, ключ не нужен" },
  { id: "custom-openai", name: "Свой адрес (OpenAI-формат)", proto: "openai", defaultModel: "", custom: true, hint: "KoboldCPP, vLLM, любой прокси" },
  { id: "custom-anthropic", name: "Свой адрес (Anthropic-формат)", proto: "anthropic", defaultModel: "", custom: true, hint: "Любой прокси с Messages API" }
];

export function findProvider(id: unknown): Provider | undefined {
  return PROVIDERS.find(p => p.id === id);
}
