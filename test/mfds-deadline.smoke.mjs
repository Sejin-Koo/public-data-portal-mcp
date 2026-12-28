// 식약처·온비드 조회 — 원천이 응답하지 않아도 시간 한도 안에 안내를 돌려주는지(네트워크 없이 fetch 흉내). 실행: node test/mfds-deadline.smoke.mjs
process.env.TOOL_DEADLINE_MS = "6000"; process.env.DATA_PORTAL_KEY = process.env.DATA_PORTAL_KEY || "test";
const m = await import("../lib/onbid_mfds_client.js");
let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log("FAIL", msg); } };
let calls = 0;
const hang = (url, o = {}) => { calls++; return new Promise((_, rej) => { const s = o.signal; if (s) s.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))); }); };
globalThis.fetch = hang;
const run = async (name, fn) => {
  const t0 = Date.now(); const r = await fn(); const ms = Date.now() - t0;
  ok(ms < 7500 && r.ok === false && r.timeLimited === true && /제한 시간/.test(r.resultMsg), `${name}: ${ms}ms ${JSON.stringify(r).slice(0, 160)}`);
};
await Promise.all([
  run("낱알식별(실패 인자)", () => m.searchPillIdentification({ itemName: "이구라티모드", limit: 10 })),
  run("e약은요", () => m.searchDrugEasyInfo({ itemName: "타이레놀" })),
  run("허가 목록", () => m.searchDrugPermissionList({ itemName: "타이레놀" })),
  run("주성분", () => m.searchDrugIngredients({ productName: "타이레놀" })),
  run("건강기능식품(업체)", () => m.searchHealthFood({ entpName: "종근당" })),
  run("온비드 상세", () => m.getOnbidRealEstateDetail({ cltrMngNo: "1", pbctCdtnNo: "1" })),
  run("온비드 목록(행정동 재시도)", () => m.searchOnbidRealEstate({ eupmyeondong: "교문2동" })),
]);
// 원천 이름 — 온비드는 온비드, 식약처는 식약처로 안내(2026-12-28)
{
  const r1 = await m.searchOnbidRealEstate({ sido: "서울특별시", limit: 3 });
  ok(/온비드/.test(r1.resultMsg) && !/식약처|제품명/.test(r1.resultMsg), "온비드 시간 한도 안내의 원천 이름 " + String(r1.resultMsg).slice(0, 120));
  const r2 = await m.searchDrugEasyInfo({ itemName: "타이레놀" });
  ok(/식약처/.test(r2.resultMsg) && !/온비드/.test(r2.resultMsg), "식약처 시간 한도 안내의 원천 이름 " + String(r2.resultMsg).slice(0, 120));
}
// 정상 응답은 그대로
globalThis.fetch = async () => new Response(JSON.stringify({ header: { resultCode: "00", resultMsg: "NORMAL SERVICE." }, body: { totalCount: 1, pageNo: 1, numOfRows: 10, items: [{ ITEM_NAME: "가" }] } }), { status: 200 });
const r = await m.searchPillIdentification({ itemName: "가" });
ok(r.ok && r.items.length === 1 && !r.timeLimited, "정상 응답 " + JSON.stringify(r).slice(0, 160));
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
