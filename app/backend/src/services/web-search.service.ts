/**
 * Web search via Tavily — used by agentic loops and evidence ingestion to
 * discover candidate URLs. Optional: requires `TAVILY_KEY` env. Routes/MCP
 * tools should check `isWebSearchConfigured()` before exposing the capability.
 */

export interface WebSearchResult {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly score: number;
  /** Full extracted page text, when `includeRawContent` is requested. */
  readonly rawContent?: string;
}

export interface WebSearchResponse {
  readonly query: string;
  /** Tavily's one-paragraph synthesized answer, when `includeAnswer` is true. */
  readonly answer?: string;
  readonly results: WebSearchResult[];
}

interface TavilyResult {
  readonly title?: string;
  readonly url?: string;
  readonly content?: string;
  readonly score?: number;
  readonly raw_content?: string | null;
}

interface TavilyResponse {
  readonly query: string;
  readonly answer?: string;
  readonly results?: TavilyResult[];
}

export function isWebSearchConfigured(): boolean {
  return (process.env["TAVILY_KEY"] ?? "").length > 0;
}

export interface WebSearchOptions {
  readonly limit?: number;
  /** "basic" (faster, cheaper) or "advanced" (more thorough, ~2x cost). */
  readonly depth?: "basic" | "advanced";
  readonly includeAnswer?: boolean;
  /** Ask Tavily to inline full page text in each result. */
  readonly includeRawContent?: boolean;
  readonly includeDomains?: readonly string[];
  readonly excludeDomains?: readonly string[];
}

export async function webSearch(
  query: string,
  opts: WebSearchOptions = {}
): Promise<WebSearchResponse> {
  const apiKey = process.env["TAVILY_KEY"];
  if (apiKey === undefined || apiKey === "") {
    throw new Error("Web search is not configured. Set TAVILY_KEY to enable.");
  }

  const limit = Math.min(Math.max(opts.limit ?? 5, 1), 20);

  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      query,
      search_depth: opts.depth ?? "basic",
      max_results: limit,
      include_answer: opts.includeAnswer ?? false,
      include_raw_content: opts.includeRawContent ?? false,
      include_domains: opts.includeDomains,
      exclude_domains: opts.excludeDomains,
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `Tavily search failed: ${response.status} ${response.statusText} — ${body.slice(0, 500)}`
    );
  }

  const data = (await response.json()) as TavilyResponse;

  const results: WebSearchResult[] = (data.results ?? []).map((r) => {
    const base: WebSearchResult = {
      title: r.title ?? "",
      url: r.url ?? "",
      snippet: r.content ?? "",
      score: typeof r.score === "number" ? r.score : 0,
    };
    if (typeof r.raw_content === "string" && r.raw_content.length > 0) {
      return { ...base, rawContent: r.raw_content };
    }
    return base;
  });

  const response2: WebSearchResponse =
    typeof data.answer === "string" && data.answer.length > 0
      ? { query: data.query, answer: data.answer, results }
      : { query: data.query, results };
  return response2;
}
