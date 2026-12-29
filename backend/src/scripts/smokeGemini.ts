import { loadConfig } from '../config/env.js';
import { GeminiProvider } from '../services/ai/geminiProvider.js';
import { getModeInstruction } from '../services/ai/buildContext.js';

async function main(): Promise<void> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.error(
      'GEMINI_API_KEY is not set. Configure GEMINI_API_KEY privately in backend/.env or your shell before running smoke:gemini.',
    );
    process.exit(1);
  }
  const config = loadConfig({ ...process.env, AI_PROVIDER: 'gemini', GEMINI_API_KEY: apiKey });
  const provider = new GeminiProvider({ apiKey: config.geminiApiKey, model: config.geminiModel });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  let visible = '';
  let outcome = 'missing';

  try {
    for await (const event of provider.streamReply(
      {
        mode: 'professional',
        systemInstruction: getModeInstruction('professional'),
        history: [],
        prompt: 'Reply with a single short sentence confirming you can hear me.',
        maxOutputTokens: 128,
        model: config.geminiModel,
      },
      controller.signal,
    )) {
      if (event.type === 'text') {
        visible += event.text;
      } else {
        outcome = event.outcome.kind;
      }
    }
  } finally {
    clearTimeout(timer);
  }

  if (outcome !== 'completed' || visible.trim().length === 0) {
    console.error(`Gemini smoke check failed: outcome=${outcome}, textLength=${visible.length}`);
    process.exit(1);
  }

  console.log(`Gemini smoke check OK (model=${config.geminiModel}, chars=${visible.length}).`);
}

main().catch((err) => {
  console.error(
    'Gemini smoke check error. Check configuration and service availability.',
    typeof err,
  );
  process.exit(1);
});
