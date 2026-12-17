/**
 * The AI behind bot translations and log labels: Groq (console.groq.com),
 * key in GROQ_API_KEY. Groq counts the tokens a request may use against the
 * per-minute limit (8,000 on the free plan), so ask for no more than needed.
 */

const MODEL = "openai/gpt-oss-120b";

export function groqEnabled(): boolean {
  return !!process.env.GROQ_API_KEY?.trim();
}

/** Groq's rate limit was hit; retryMs is how long it asks us to wait. */
export class GroqLimitError extends Error {
  constructor(readonly retryMs: number) {
    super(`Groq 429: rate limit, retry in ${Math.ceil(retryMs / 1000)}s`);
  }
}

/** Asks for a JSON object and returns it parsed. The system prompt must mention JSON. */
export async function askGroqJson(opts: { system: string; user: string; maxTokens: number; timeoutMs: number }): Promise<unknown> {
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${process.env.GROQ_API_KEY!.trim()}` },
    body: JSON.stringify({
      model: MODEL,
      max_completion_tokens: opts.maxTokens,
      reasoning_effort: "low",
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: opts.system },
        { role: "user", content: opts.user },
      ],
    }),
    signal: AbortSignal.timeout(opts.timeoutMs),
  });
  if (res.status === 429) {
    const seconds = Number(res.headers.get("retry-after"));
    throw new GroqLimitError((seconds > 0 ? seconds : 60) * 1000);
  }
  if (!res.ok) throw new Error(`Groq ${res.status}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string | null } }[] };
  return JSON.parse(data.choices?.[0]?.message?.content || "null");
}
