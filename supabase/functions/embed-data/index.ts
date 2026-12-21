// data 테이블에서 embedding 이 비어 있는 행을 Gemini(gemini-embedding-2)로 임베딩해 저장한다.
// 필요한 비밀값: GEMINI_API_KEY  (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY 는 자동 제공)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const MODEL = "gemini-embedding-2";
const DIMENSIONS = 768;

async function embed(title: string, content: string, apiKey: string): Promise<number[]> {
  // gemini-embedding-2 는 task_type 대신 문서용 프롬프트 형식을 사용
  const text = `title: ${title || "none"} | text: ${content}`;
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:embedContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        model: `models/${MODEL}`,
        content: { parts: [{ text }] },
        output_dimensionality: DIMENSIONS,
      }),
    },
  );
  const body = await res.json();
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${JSON.stringify(body)}`);
  const values: number[] | undefined = body?.embedding?.values;
  if (!values || values.length !== DIMENSIONS) {
    throw new Error(`Unexpected embedding length: ${values?.length}`);
  }
  return values;
}

Deno.serve(async () => {
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) {
    return Response.json({ error: "GEMINI_API_KEY secret is not set" }, { status: 500 });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const { data: rows, error } = await supabase
    .from("data")
    .select("id, title, content")
    .is("embedding", null)
    .order("id")
    .limit(100);
  if (error) return Response.json({ error: error.message }, { status: 500 });

  const results: { id: number; ok: boolean; error?: string }[] = [];
  for (const row of rows ?? []) {
    try {
      const vector = await embed(row.title, row.content, apiKey);
      const { error: upErr } = await supabase
        .from("data")
        .update({ embedding: JSON.stringify(vector) })
        .eq("id", row.id);
      if (upErr) throw new Error(upErr.message);
      results.push({ id: row.id, ok: true });
    } catch (e) {
      results.push({ id: row.id, ok: false, error: String(e) });
    }
  }

  return Response.json({
    model: MODEL,
    dimensions: DIMENSIONS,
    processed: results.length,
    succeeded: results.filter((r) => r.ok).length,
    results,
  });
});
