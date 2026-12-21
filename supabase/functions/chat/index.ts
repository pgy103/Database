// 회사 규정 챗봇: 질문 임베딩 → 관련 규정 검색(match_data) → Gemini로 답변 생성
// 필요한 비밀값: GEMINI_API_KEY  (선택: GEMINI_CHAT_MODEL)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const EMBED_MODEL = "gemini-embedding-2";
// 앞에서부터 시도, 과부하(503/429)·없는 모델(404)이면 다음 모델로 넘어감
const CHAT_MODELS = (Deno.env.get("GEMINI_CHAT_MODEL") ?? "gemini-3.8-flash,gemini-3.7-flash,gemini-3.5-flash-lite")
  .split(",").map((m) => m.trim()).filter(Boolean);
const GEMINI = "https://generativelanguage.googleapis.com/v1beta/models";
const MIN_SIMILARITY = 0.5;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

type Turn = { role: "user" | "assistant"; text: string };

class GeminiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// 503/429/시간초과는 1번 재시도 (1초 대기), 요청당 15초 제한
// (최악의 경우 임베딩 2회 + 모델 3개 × 2회 = 15초 × 8 ≈ 124초로 실행 한도 150초 안에 끝남)
async function gemini(path: string, body: unknown, apiKey: string) {
  for (let attempt = 0; ; attempt++) {
    let status = 0, message = "";
    try {
      const res = await fetch(`${GEMINI}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      const data = await res.json();
      if (res.ok) return data;
      status = res.status;
      message = data?.error?.message ?? JSON.stringify(data);
    } catch (e) {
      status = 504;
      message = e instanceof Error ? e.message : String(e);
    }
    const retryable = status === 503 || status === 429 || status === 504;
    if (!retryable || attempt >= 1) throw new GeminiError(status, `Gemini ${status}: ${message}`);
    await sleep(1000 * (attempt + 1));
  }
}

async function generate(body: unknown, apiKey: string) {
  let lastErr: unknown;
  for (const model of CHAT_MODELS) {
    try {
      return { model, data: await gemini(`${model}:generateContent`, body, apiKey) };
    } catch (e) {
      lastErr = e;
      const s = e instanceof GeminiError ? e.status : 0;
      if (![404, 429, 503, 504].includes(s)) throw e;
      console.warn(`model ${model} failed (${s}), trying next`);
    }
  }
  throw lastErr;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) return json({ error: "GEMINI_API_KEY secret is not set" }, 500);

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // 로그인한 사용자만 사용 가능 (anon 키만으로는 호출 불가)
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth, error: authErr } = await supabase.auth.getUser(token);
  if (authErr || !auth?.user) return json({ error: "로그인이 필요합니다." }, 401);

  let question = "";
  let history: Turn[] = [];
  try {
    const body = await req.json();
    question = String(body.question ?? "").trim().slice(0, 1000);
    history = Array.isArray(body.history) ? body.history.slice(-6) : [];
  } catch { /* 잘못된 JSON */ }
  if (!question) return json({ error: "question 이 필요합니다." }, 400);

  try {
    // 1) 질문 임베딩 (문서는 "title: | text:" 형식, 질문은 question answering 형식)
    const emb = await gemini(`${EMBED_MODEL}:embedContent`, {
      model: `models/${EMBED_MODEL}`,
      content: { parts: [{ text: `task: question answering | query: ${question}` }] },
      output_dimensionality: 768,
    }, apiKey).catch((e) => { throw new Error(`[임베딩] ${e.message}`); });

    // 2) 관련 규정 검색
    const { data: matches, error } = await supabase.rpc("match_data", {
      query_embedding: JSON.stringify(emb.embedding.values),
      match_count: 4,
    });
    if (error) throw new Error(error.message);

    type Source = { id: number; category: string; title: string; content: string; similarity: number | null; via: "category" | "search" };
    const sources: Source[] = [];

    // 2-1) 질문에 카테고리 이름(예: "보안", "인사규정")이 있으면 그 카테고리 규정을 모두 포함
    const { data: cats } = await supabase.from("category").select("id, title");
    const q = question.replace(/\s+/g, "");
    const mentioned = (cats ?? []).filter((c: { title: string }) => q.includes(c.title.replace(/규정$/, "")));
    if (mentioned.length) {
      const { data: rows } = await supabase
        .from("data")
        .select("id, title, content, category_id")
        .in("category_id", mentioned.map((c: { id: number }) => c.id))
        .order("id");
      for (const r of rows ?? []) {
        const cat = mentioned.find((c: { id: number }) => c.id === r.category_id);
        const sim = (matches ?? []).find((m: { id: number }) => m.id === r.id)?.similarity ?? null;
        sources.push({ id: r.id, category: cat.title, title: r.title, content: r.content, similarity: sim, via: "category" });
      }
    }

    // 2-2) 유사도 검색 결과 추가 (중복 제외)
    for (const m of matches ?? []) {
      if (m.similarity < MIN_SIMILARITY || sources.some((s) => s.id === m.id)) continue;
      sources.push({ ...m, via: "search" });
    }

    const context = sources.length
      ? sources.map((s, i) => `[${i + 1}] ${s.category} > ${s.title}\n${s.content}`).join("\n\n")
      : "(관련 규정을 찾지 못함)";

    // 3) 답변 생성
    const categoryList = (cats ?? []).map((c: { title: string }) => c.title).join(", ");
    const system = [
      "당신은 회사 규정 안내 챗봇입니다. 아래 <규정>에 제공된 내용을 근거로 한국어로 답하세요.",
      `회사 규정은 카테고리(${categoryList})별로 여러 개의 규정으로 구성되어 있습니다.`,
      "",
      "답변 원칙:",
      "- 특정 카테고리 전체(예: '보안 규정에 대해 설명해줘')나 여러 규정의 요약을 요청하면, <규정>에 있는 해당 규정들을 규정별로 핵심만 정리해서 답하세요.",
      "- 질문과 표현이 정확히 같지 않아도 <규정>의 내용으로 답할 수 있으면 답하세요.",
      "- <규정>에 질문과 관련된 내용이 전혀 없을 때만 '등록된 규정에서 찾을 수 없습니다. 담당 부서에 문의해 주세요.'라고 답하세요.",
      "- <규정>에 없는 사실을 지어내지 마세요.",
      "- 핵심부터 간결하게 말하고, 근거 규정명과 조항을 (예: 연차휴가 규정 제3조) 형식으로 밝히세요.",
      "",
      "<규정>",
      context,
      "</규정>",
    ].join("\n");

    const contents = [
      ...history
        .filter((t) => t && typeof t.text === "string" && (t.role === "user" || t.role === "assistant"))
        .map((t) => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: t.text.slice(0, 2000) }] })),
      { role: "user", parts: [{ text: question }] },
    ];

    const { model, data: gen } = await generate({
      systemInstruction: { parts: [{ text: system }] },
      contents,
    }, apiKey).catch((e) => { throw new Error(`[답변 생성] ${e.message}`); });

    const answer = (gen?.candidates?.[0]?.content?.parts ?? [])
      .filter((p: { thought?: boolean }) => !p.thought)
      .map((p: { text?: string }) => p.text ?? "").join("").trim() || "답변을 생성하지 못했습니다.";

    return json({
      answer,
      model,
      sources: sources.map((s) => ({
        id: s.id, category: s.category, title: s.title, via: s.via,
        similarity: s.similarity == null ? null : Math.round(s.similarity * 1000) / 1000,
      })),
    });
  } catch (e) {
    console.error(e);
    return json({ error: String(e instanceof Error ? e.message : e) }, 500);
  }
});
