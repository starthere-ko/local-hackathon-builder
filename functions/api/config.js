// Cloudflare Pages Function: /api/config
// D1 바인딩(env.DB)이 연결되어 있으면 Cloudflare D1(+R2) 백엔드 모드를 활성화합니다.
// (env.DB가 없고 SUPABASE 환경변수가 있을 경우 기존 Supabase 모드와도 하위 호환됩니다.)
export async function onRequestGet(context) {
  const env = (context && context.env) || {};
  const hasD1 = Boolean(env.DB);
  const payload = {
    BACKEND_MODE: hasD1 ? "cloudflare" : "",
    API_BASE: hasD1 ? "/api" : "",
    STORAGE_MODE: hasD1 ? (env.PHOTOS ? "r2" : "d1") : "",
    SUPABASE_URL: !hasD1 && env.SUPABASE_URL ? String(env.SUPABASE_URL).trim() : "",
    SUPABASE_ANON_KEY: !hasD1 && env.SUPABASE_ANON_KEY ? String(env.SUPABASE_ANON_KEY).trim() : ""
  };

  if (env.SCHOOL_NAME) payload.SCHOOL_NAME = String(env.SCHOOL_NAME).trim();
  if (env.AUTH_IDENTIFIER_MODE) payload.AUTH_IDENTIFIER_MODE = String(env.AUTH_IDENTIFIER_MODE).trim();

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, max-age=0"
    }
  });
}
