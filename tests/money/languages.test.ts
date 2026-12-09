// Run with `npm run test:money`. The language menu's list and Google Translate's cookie.
import { LANGUAGES, langFromGoogCookie, languageByCode } from "@/lib/i18n/languages";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}`, detail ?? ""); }
}

console.log("\n1. The list");
check("about 70 languages", LANGUAGES.length >= 60, LANGUAGES.length);
check("English first", LANGUAGES[0].code === "en");
check("no duplicate codes", new Set(LANGUAGES.map((l) => l.code)).size === LANGUAGES.length);
for (const code of ["ru", "vi", "kk", "bn", "uk"]) check(`client's ${code} is there`, !!languageByCode(code));

console.log("\n2. Reading Google's cookie");
check("/en/ru → ru", langFromGoogCookie("/en/ru") === "ru");
check("encoded %2Fen%2Fzh-CN → zh-CN", langFromGoogCookie("%2Fen%2Fzh-CN") === "zh-CN");
check("no cookie → en", langFromGoogCookie(null) === "en");
check("unknown language → en", langFromGoogCookie("/en/xx") === "en");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
