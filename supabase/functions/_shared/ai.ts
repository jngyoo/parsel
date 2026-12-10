import Anthropic from "npm:@anthropic-ai/sdk";
import { HttpError } from "./http.ts";
import { SYSTEM_PROMPTS } from "./prompts.generated.ts";

export const MODEL = "claude-opus-5-5";

let client: Anthropic | null = null;

function anthropic(): Anthropic {
  if (client) return client;
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) throw new HttpError(500, "ANTHROPIC_API_KEY is not set in the Supabase Edge Function secrets.");
  client = new Anthropic({ apiKey, timeout: 45_000, maxRetries: 1 });
  return client;
}

export type PromptName = keyof typeof SYSTEM_PROMPTS;

// One stateless request per call: the model sees only the system prompt and `input`,
// never earlier turns, other recipients' drafts, or anything the caller did not pass in.
export async function generateJson<T>(
  prompt: PromptName,
  input: unknown,
  schema: Record<string, unknown>,
  effort: "low" | "medium" | "high",
): Promise<T> {
  const response = await anthropic().beta.messages.create({
    model: MODEL,
    max_tokens: 8000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM_PROMPTS[prompt],
    messages: [{ role: "user", content: JSON.stringify(input) }],
    output_config: { effort, format: { type: "json_schema", schema } },
  } as never);

  if (response.stop_reason === "refusal") throw new HttpError(502, "The AI declined this request. Edit the text and try again.");
  if (response.stop_reason === "max_tokens") throw new HttpError(502, "The AI response was cut off. Try again.");
  const text = response.content.find((block: { type: string }) => block.type === "text") as { text: string } | undefined;
  if (!text) throw new HttpError(502, "The AI returned no answer. Try again.");
  try {
    return JSON.parse(text.text) as T;
  } catch {
    throw new HttpError(502, "The AI returned malformed output. Try again.");
  }
}
