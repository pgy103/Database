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
    const sources = (matches ?? []).filter((m: { similarity: number }) => m.similarity >= MIN_SIMILARITY);

    const context = sources.length
      ? sources.map((s: { category: string; title: string; content: string }, i: number) =>
          `[${i + 1}] ${s.category} > ${s.title}\n${s.content}`).join("\n\n")
      : "(관련 규정을 찾지 못함)";

    // 3) 답변 생성
    const system = [
      "당신은 회사 규정 안내 챗봇입니다. 반드시 아래 <규정>에 있는 내용만 근거로 한국어로 답하세요.",
      "규정에 없는 내용은 추측하지 말고 '등록된 규정에서 찾을 수 없습니다. 담당 부서에 문의해 주세요.'라고 답하세요.",
      "답변은 간결하게 핵심부터 말하고, 근거가 된 규정명과 조항을 (예: 연차휴가 규정 제3조) 형식으로 밝히세요.",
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
      sources: sources.map((s: { id: number; category: string; title: string; similarity: number }) => ({
        id: s.id, category: s.category, title: s.title, similarity: Math.round(s.similarity * 1000) / 1000,
      })),
    });
  } catch (e) {
    console.error(e);
    return json({ error: String(e instanceof Error ? e.message : e) }, 500);
  }
});
