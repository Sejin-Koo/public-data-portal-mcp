// 온비드 입찰결과 — 도구 전체 시간 예산(2027-01-01). 목록 뒤 다른 유형 회차·결과상세가 제각기 새 시간을 써서
// Vercel 60초를 넘겨 결과 없이 끊기던 것(2026-12-31·2027-01-01 자동 점검). 실행: node test/onbid-results-budget.smoke.mjs
process.env.TOOL_DEADLINE_MS = "6000"; process.env.DATA_GO_KR_KEY ||= "x"; process.env.DATA_GO_KR_SERVICE_KEY ||= "x";
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? "  OK  " : "  NG  ") + m); };
const hang = (o = {}) => new Promise((_, rej) => { const s = o.signal; if (s) s.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))); });
const row = (n, p) => ({ pbancMngNo: n, pbctNo: p, pbctNsq: String(p), cltrOpbdDt: "202612301100", onbidPbancNm: "공고 " + n, exctStatNm: "개찰완료" });
const json = (rows) => new Response(JSON.stringify({ header: { resultCode: "00", resultMsg: "OK" }, body: { totalCount: rows.length, items: { item: rows } } }), { status: 200, headers: { "content-type": "application/json" } });
let mode = "all";
globalThis.fetch = async (u, o) => {
  const s = String(u), q = new URL(s).searchParams;
  if (mode === "all") return hang(o);
  // 본 목록(부동산)은 바로 주고, 다른 유형 회차·결과상세는 응답하지 않음
  if ((s.includes("RsltList") || s.includes("PbancList")) && q.get("cltrTypeCd") === "0001") return json([row("A", 1), row("B", 1)]);
  return hang(o);
};
const { searchOnbidBidResults: S, searchOnbidNotices: N, getOnbidNoticeDetail: G } = await import("../lib/onbid_notice_client.js");
let t0 = Date.now();
const a = await S({ limit: 3, maxPages: 1 });
let ms = Date.now() - t0;
ok(ms < 7500 && a.ok === false, `원천 무응답: ${ms}ms 안에 실패 안내 ${JSON.stringify(a).slice(0, 140)}`);
mode = "list";
t0 = Date.now();
const b = await S({ limit: 3, maxPages: 1, prptDivCd: "0007" });
ms = Date.now() - t0;
ok(ms < 7500 && b.ok === true && b.공고.length === 2, `목록 뒤 조회 무응답: ${ms}ms 안에 목록은 돌려줌`);
ok(b.다른유형으로분류된회차 && /시간상한/.test(JSON.stringify(b.다른유형으로분류된회차)), "다른 유형 회차를 못 받았음을 알림");
ok(b.공고.every((g) => g.결과상세 && g.결과상세.조회됨 === false), "결과상세를 못 받은 공고에 실패 표시 " + JSON.stringify(b.공고[0].결과상세).slice(0, 120));
t0 = Date.now();
const c = await S({ pbancMngNo: "A" });
ms = Date.now() - t0;
ok(ms < 7500, `공고 하나 조회도 예산 안: ${ms}ms`);
t0 = Date.now();
const n = await N({ limit: 3, maxPages: 1, prptDivCd: "0007" });
ms = Date.now() - t0;
ok(ms < 7500 && n.ok !== false && /시간상한/.test(JSON.stringify(n.다른유형으로분류된회차 || {})), `공고 목록도 예산 안: ${ms}ms`);
mode = "all";
t0 = Date.now();
const g = await G({ pbancMngNo: "A", sections: ["공고", "입찰", "물건"] });
ms = Date.now() - t0;
ok(ms < 7500, `공고 상세도 예산 안: ${ms}ms`);
console.log(`통과 ${pass} / 실패 ${fail}`); process.exit(fail ? 1 : 0);
