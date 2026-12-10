import Anthropic from "npm:@anthropic-ai/sdk";
import { HttpError } from "./http.ts";

export const MODEL = "claude-opus-5-5";

const client = new Anthropic({ timeout: 45_000, maxRetries: 1 });

export type PromptName = "ingest" | "draft" | "check";

const promptCache = new Map<PromptName, string>();

async function systemPrompt(name: PromptName): Promise<string> {
  let text = promptCache.get(name);
  if (!text) {
    text = await Deno.readTextFile(new URL(`./prompts/${name}_system.md`, import.meta.url));
    promptCache.set(name, text);
  }
  return text;
}

// One stateless request per call: the model sees only the system prompt and `input`,
// never earlier turns, other recipients' drafts, or anything the caller did not pass in.
export async function generateJson<T>(
  prompt: PromptName,
  input: unknown,
  schema: Record<string, unknown>,
  effort: "low" | "medium" | "high",
): Promise<T> {
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 8000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: await systemPrompt(prompt),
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
