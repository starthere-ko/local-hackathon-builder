// Cloudflare Pages Function: /api/config
// Cloudflare Pages 대시보드 > Settings > Environment variables 에 등록된
// SUPABASE_URL, SUPABASE_ANON_KEY 값을 클라이언트에 안전하게 전달합니다.
export async function onRequestGet(context) {
  const payload = {
    SUPABASE_URL: (context.env && context.env.SUPABASE_URL) ? String(context.env.SUPABASE_URL).trim() : "",
    SUPABASE_ANON_KEY: (context.env && context.env.SUPABASE_ANON_KEY) ? String(context.env.SUPABASE_ANON_KEY).trim() : ""
  };

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, max-age=0"
    }
  });
}
