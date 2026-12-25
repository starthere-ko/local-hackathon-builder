// Supabase Free Tier 연결 설정 (local-hackathon-builder · ap-northeast-2)
// 방법 1 (권장 - Cloudflare Pages): 대시보드 Environment Variables에
//   SUPABASE_URL, SUPABASE_ANON_KEY를 등록하면 /api/config 에서 자동 주입됩니다.
// 방법 2 (정적/직접 업로드): 아래 공개 URL과 publishable(anon) 키로 바로 연결됩니다.
window.APP_CONFIG = Object.assign({
  SUPABASE_URL: "https://fdcichhwbvoefodskjcd.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_pzetbkmwcbPvrZ2hi5t9gQ_GOg009uU"
}, window.APP_CONFIG || {});
