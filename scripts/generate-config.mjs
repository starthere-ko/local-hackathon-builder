import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const envPath = path.join(rootDir, '.env');
const configPath = path.join(rootDir, 'config.js');

function parseDotEnv(content) {
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

let fileEnv = {};
if (fs.existsSync(envPath)) {
  fileEnv = parseDotEnv(fs.readFileSync(envPath, 'utf8'));
}

const supabaseUrl = String(process.env.SUPABASE_URL || fileEnv.SUPABASE_URL || '').trim();
const supabaseAnonKey = String(process.env.SUPABASE_ANON_KEY || fileEnv.SUPABASE_ANON_KEY || '').trim();

const output = `// 자동 생성된 Supabase Free Tier 연결 설정 (scripts/generate-config.mjs)
window.APP_CONFIG = Object.assign({
  SUPABASE_URL: ${JSON.stringify(supabaseUrl)},
  SUPABASE_ANON_KEY: ${JSON.stringify(supabaseAnonKey)}
}, window.APP_CONFIG || {});
`;

fs.writeFileSync(configPath, output, 'utf8');
console.log(
  `[config:generate] config.js 생성 완료 (SUPABASE_URL: ${supabaseUrl ? '설정됨' : '비어있음'}, SUPABASE_ANON_KEY: ${supabaseAnonKey ? '설정됨' : '비어있음'})`
);
