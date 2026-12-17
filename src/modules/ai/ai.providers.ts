import { env } from '../../config/env';
import { AppError } from '../../lib/errors';

export interface AiCompletionRequest {
  systemPrompt: string;
  userPrompt: string;
  modelKey?: string;
  temperature?: number;
  maxOutputTokens?: number;
}

export interface AiCompletionResponse {
  text: string;
  providerCode: string;
  modelKey: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
}

export interface AiProviderAdapter {
  readonly code: string;
  isConfigured(): boolean;
  complete(request: AiCompletionRequest): Promise<AiCompletionResponse>;
}

export class GeminiProviderAdapter implements AiProviderAdapter {
  public readonly code = 'gemini';

  constructor(
    private readonly apiKey: string = env.GEMINI_API_KEY,
    private readonly defaultModel: string = env.GEMINI_DEFAULT_MODEL
  ) {}

  isConfigured(): boolean {
    return Boolean(this.apiKey && this.apiKey.trim().length > 0);
  }

  async complete(request: AiCompletionRequest): Promise<AiCompletionResponse> {
    if (!this.isConfigured()) {
      throw new AppError(
        503,
        'AI_PROVIDER_NOT_CONFIGURED',
        'Cloud AI provider (Gemini) is not configured on the server. Basic Mode and Local AI Mode remain available.'
      );
    }

    const modelKey = request.modelKey || this.defaultModel;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      modelKey
    )}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

    const start = Date.now();
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: request.systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: request.userPrompt }] }],
        generationConfig: {
          temperature: request.temperature ?? 0.2,
          maxOutputTokens: request.maxOutputTokens ?? 800,
        },
      }),
    });

    const latencyMs = Date.now() - start;
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new AppError(502, 'AI_PROVIDER_ERROR', `Cloud AI provider returned status ${res.status}.`, {
        provider: this.code,
        detail: errBody.slice(0, 300),
      });
    }

    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      };
    };

    const text =
      json.candidates?.[0]?.content?.parts
        ?.map((p) => p.text ?? '')
        .join('')
        .trim() ?? '';

    const promptTokens = json.usageMetadata?.promptTokenCount ?? Math.ceil((request.systemPrompt.length + request.userPrompt.length) / 4);
    const completionTokens = json.usageMetadata?.candidatesTokenCount ?? Math.ceil(text.length / 4);
    const totalTokens = json.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens;
    const estimatedCostUsd = (promptTokens * 0.00015 + completionTokens * 0.0006) / 1000;

    return {
      text,
      providerCode: this.code,
      modelKey,
      promptTokens,
      completionTokens,
      totalTokens,
      estimatedCostUsd,
      latencyMs,
    };
  }
}

export class OpenAiCompatibleAdapter implements AiProviderAdapter {
  public readonly code = 'openai';

  constructor(
    private readonly apiKey: string = env.OPENAI_API_KEY,
    private readonly baseUrl: string = env.OPENAI_BASE_URL,
    private readonly defaultModel: string = env.OPENAI_DEFAULT_MODEL
  ) {}

  isConfigured(): boolean {
    return Boolean(this.apiKey && this.apiKey.trim().length > 0);
  }

  async complete(request: AiCompletionRequest): Promise<AiCompletionResponse> {
    if (!this.isConfigured()) {
      throw new AppError(
        503,
        'AI_PROVIDER_NOT_CONFIGURED',
        'Cloud AI provider (OpenAI-compatible) is not configured on the server. Basic Mode and Local AI Mode remain available.'
      );
    }

    const modelKey = request.modelKey || this.defaultModel;
    const url = `${this.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const start = Date.now();

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: modelKey,
        temperature: request.temperature ?? 0.2,
        max_tokens: request.maxOutputTokens ?? 800,
        messages: [
          { role: 'system', content: request.systemPrompt },
          { role: 'user', content: request.userPrompt },
        ],
      }),
    });

    const latencyMs = Date.now() - start;
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new AppError(502, 'AI_PROVIDER_ERROR', `Cloud AI provider returned status ${res.status}.`, {
        provider: this.code,
        detail: errBody.slice(0, 300),
      });
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };

    const text = json.choices?.[0]?.message?.content?.trim() ?? '';
    const promptTokens = json.usage?.prompt_tokens ?? Math.ceil((request.systemPrompt.length + request.userPrompt.length) / 4);
    const completionTokens = json.usage?.completion_tokens ?? Math.ceil(text.length / 4);
    const totalTokens = json.usage?.total_tokens ?? promptTokens + completionTokens;
    const estimatedCostUsd = (promptTokens * 0.00015 + completionTokens * 0.0006) / 1000;

    return {
      text,
      providerCode: this.code,
      modelKey,
      promptTokens,
      completionTokens,
      totalTokens,
      estimatedCostUsd,
      latencyMs,
    };
  }
}

export class AiProviderRegistry {
  private readonly providers = new Map<string, AiProviderAdapter>();

  constructor(adapters?: AiProviderAdapter[]) {
    const list = adapters ?? [new GeminiProviderAdapter(), new OpenAiCompatibleAdapter()];
    for (const adapter of list) {
      this.providers.set(adapter.code, adapter);
    }
  }

  getAdapter(preferredCode?: string): AiProviderAdapter {
    const requested = preferredCode || env.AI_DEFAULT_PROVIDER;
    const primary = this.providers.get(requested);
    if (primary && primary.isConfigured()) {
      return primary;
    }
    for (const adapter of this.providers.values()) {
      if (adapter.isConfigured()) {
        return adapter;
      }
    }
    if (primary) return primary;
    throw new AppError(503, 'AI_PROVIDER_NOT_CONFIGURED', 'No Cloud AI provider is configured.');
  }

  hasConfiguredProvider(): boolean {
    return Array.from(this.providers.values()).some((a) => a.isConfigured());
  }
}
