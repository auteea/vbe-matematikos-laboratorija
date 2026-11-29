import type { CallTool } from "./pipeline";

// Model calls go straight to the Anthropic Messages API with the user's own key
// (Lovable Secret ANTHROPIC_API_KEY), so generation does not use Lovable AI credits.
const MODELS = {
  creator: "claude-haiku-5-5",
  solver: "claude-sonnet-5-5",
} as const;

interface AnthropicContent {
  type: string;
  name?: string;
  input?: unknown;
}

export const callAnthropicTool: CallTool = async (role, messages, tool) => {
  const apiKey = process.env["ANTHROPIC_API_KEY"]?.trim();
  if (!apiKey) throw new Error("Nenustatytas ANTHROPIC_API_KEY. Pridėkite jį Lovable Secrets skiltyje.");
  const step = role === "creator" ? "kūrimas" : "patikra";

  const post = (forced: boolean) =>
    fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODELS[role],
        max_tokens: 16000,
        system: messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n"),
        messages: messages.filter((m) => m.role === "user").map((m) => ({ role: "user", content: m.content })),
        tools: [
          {
            name: tool.function.name,
            description: tool.function.description,
            input_schema: { ...tool.function.parameters, type: "object" },
          },
        ],
        // Some models think by default, and thinking does not allow a forced tool;
        // then the request is repeated with tool_choice "auto" (the prompt still says to call the tool).
        tool_choice: forced
          ? { type: "tool", name: tool.function.name, disable_parallel_tool_use: true }
          : { type: "auto" },
      }),
    });

  type ApiError = { error?: { type?: string; message?: string } } | null;
  let res: Response;
  let body: ApiError = null;
  try {
    res = await post(true);
    if (res.status === 400) {
      body = (await res.json().catch(() => null)) as ApiError;
      const msg = body?.error?.message?.toLowerCase() ?? "";
      if (msg.includes("tool_choice") || msg.includes("thinking")) {
        res = await post(false);
        body = null;
      }
    }
  } catch {
    throw new Error(`Nepavyko susisiekti su Anthropic API (${step}). Pabandykite vėliau.`);
  }

  if (!res.ok) {
    body ??= (await res.json().catch(() => null)) as ApiError;
    const type = body?.error?.type ?? String(res.status);
    const detail = body?.error?.message ?? "";
    console.error("Anthropic API error", { role, model: MODELS[role], status: res.status, type, message: detail });
    if (res.status === 401) throw new Error("Neteisingas ANTHROPIC_API_KEY. Patikrinkite raktą Lovable Secrets skiltyje.");
    if (res.status === 429 || res.status === 529) throw new Error("Šiuo metu per daug užklausų. Pabandykite po kelių minučių.");
    if (detail.toLowerCase().includes("credit")) {
      throw new Error("Anthropic paskyroje baigėsi kreditai. Papildykite balansą console.anthropic.com.");
    }
    throw new Error(`Nepavyko gauti DI atsakymo (${step}: ${type}${detail ? ` – ${detail.slice(0, 200)}` : ""}).`);
  }

  const data = (await res.json()) as { content?: AnthropicContent[] };
  const call = data.content?.find((c) => c.type === "tool_use" && c.name === tool.function.name);
  if (!call) throw new Error(`DI nepateikė atsakymo (${step}). Pabandykite dar kartą.`);
  return call.input;
};
